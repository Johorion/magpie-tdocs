import { debuggerPages, findChromiumBrowser, launchChromiumLoginWindow, openDevToolsConnection } from "./browser-runtime.mjs"
import { PATHS } from "./config.mjs"
import { apiGet, checkJsonResponse } from "./http.mjs"
import { BASE_URL, NAME, PROVIDER } from "./manifest.mjs"

export const LOGIN_URL = `${BASE_URL}/desktop`

const LOGIN_HOST = new URL(BASE_URL).hostname.toLowerCase()
const COOKIE_PARENT_DOMAIN = LOGIN_HOST.split(".").slice(-2).join(".")
const LOGIN_TIMEOUT_MS = 600000
const CLOSE_STRIKES = 3
const POLL_INTERVAL_MS = 1000

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function connectBrowser(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(4000) })
  if (!response.ok) throw new Error(`调试端口返回 ${response.status}`)
  const payload = await response.json()
  const socketUrl = String(payload?.webSocketDebuggerUrl || "")
  if (!socketUrl) throw new Error("调试端口没有返回 websocket 地址")
  return openDevToolsConnection(socketUrl, { timeoutMs: 8000 })
}

export function isDocsCookie(cookie) {
  const domain = String(cookie?.domain ?? "").toLowerCase().replace(/^\./, "")
  return domain === "" || domain === COOKIE_PARENT_DOMAIN || domain === LOGIN_HOST
}

export function hasLoginCookie(cookies) {
  const names = new Set(cookies.map((cookie) => cookie.name))
  return names.has("DOC_SID") || names.has("SID") || (names.has("uid") && names.has("uid_key"))
}

function tokDomainRankOf(cookie) {
  const domain = String(cookie?.domain ?? "").toLowerCase().replace(/^\./, "")
  if (domain === LOGIN_HOST) return 0
  if (domain === COOKIE_PARENT_DOMAIN) return 1
  return 2
}

function preferredTokOf(cookies) {
  let best = null
  let bestRank = Number.POSITIVE_INFINITY
  for (const cookie of cookies) {
    if (cookie?.name !== "TOK") continue
    const rank = tokDomainRankOf(cookie)
    if (rank < bestRank) {
      best = cookie
      bestRank = rank
    }
  }
  return best
}

export function cookieStringOf(cookies) {
  const parts = []
  const seen = new Set()
  const tok = preferredTokOf(cookies)
  if (tok) {
    parts.push(`TOK=${tok.value}`)
    seen.add("TOK")
  }
  for (const cookie of cookies) {
    if (!cookie?.name || seen.has(cookie.name)) continue
    seen.add(cookie.name)
    parts.push(`${cookie.name}=${cookie.value}`)
  }
  return parts.join("; ")
}

export function credentialOfCookies(cookies) {
  const values = new Map()
  for (const cookie of cookies) {
    if (!cookie?.name || values.has(cookie.name)) continue
    values.set(cookie.name, String(cookie.value ?? ""))
  }
  return {
    cookie: cookieStringOf(cookies),
    uidKey: values.get("uid_key") ?? "",
    utype: values.get("utype") ?? "",
  }
}

async function waitForLoginCookies(port, { signal } = {}) {
  const deadline = Date.now() + LOGIN_TIMEOUT_MS
  let browser = null
  let portStrikes = 0
  let pageStrikes = 0
  const failure = (message) => {
    try {
      browser?.close()
    } catch {}
    browser = null
    return { type: "failed", error: message }
  }
  while (Date.now() < deadline) {
    if (signal?.aborted) return failure("登录已取消（本地策略）")
    let pages = null
    try {
      pages = await debuggerPages(port)
      portStrikes = 0
    } catch {
      portStrikes += 1
      if (portStrikes >= CLOSE_STRIKES) return failure("登录窗口已关闭，请重新登录")
    }
    if (pages) {
      const pageCount = pages.filter((page) => page?.type === "page").length
      pageStrikes = pageCount > 0 ? 0 : pageStrikes + 1
      if (pageStrikes >= CLOSE_STRIKES) return failure("登录窗口已关闭，请重新登录")
    }
    if (!browser) {
      try {
        browser = await connectBrowser(port)
      } catch {
        browser = null
      }
    }
    if (browser) {
      try {
        const result = await browser.send("Storage.getCookies", {}, { timeoutMs: 6000 })
        const cookies = (Array.isArray(result?.cookies) ? result.cookies : []).filter(isDocsCookie)
        if (hasLoginCookie(cookies)) return { type: "ready", cookies, browser }
      } catch {
        try {
          browser.close()
        } catch {}
        browser = null
      }
    }
    await sleep(POLL_INTERVAL_MS)
  }
  return failure("等待登录超时（本地策略）")
}

async function fetchUserInfo(credential, fetchImpl, signal) {
  const response = await apiGet(`${PATHS.USER_INFO}?get_vip_info=1`, credential, { fetchImpl, signal })
  return checkJsonResponse(response)
}

async function browserLogin({ signal, fetchImpl = fetch, persist = null } = {}) {
  const executable = findChromiumBrowser()
  if (!executable) return { type: "failed", error: "没有找到 Chromium 浏览器，无法登录（本地策略）" }
  let launched
  try {
    launched = await launchChromiumLoginWindow({
      url: LOGIN_URL,
      executable,
      startupTimeoutMs: 40000,
      profilePrefix: `magpie-${PROVIDER}-login-`,
      signal,
    })
  } catch (error) {
    return { type: "failed", error: `登录窗口启动失败：${error?.message ?? error}` }
  }
  let browser = null
  try {
    const outcome = await waitForLoginCookies(launched.port, { signal })
    if (outcome.type === "failed") return outcome
    browser = outcome.browser
    const cookiesResult = await browser.send("Storage.getCookies", {}, { timeoutMs: 8000 })
    const cookies = (Array.isArray(cookiesResult?.cookies) ? cookiesResult.cookies : []).filter(isDocsCookie)
    const credential = credentialOfCookies(cookies.length > 0 ? cookies : outcome.cookies)
    if (!credential.cookie) return { type: "failed", error: "登录成功但没有取到会话 cookie（本地策略）" }
    const userInfo = await fetchUserInfo(credential, fetchImpl, signal)
    const tinyid = String(userInfo?.tinyid ?? userInfo?.uid ?? "").trim()
    const nick = String(userInfo?.nick ?? "").trim()
    if (!tinyid) return { type: "failed", error: "登录成功但没有读到账号 id（本地策略）" }
    const result = {
      type: "success",
      access: JSON.stringify({ cookie: credential.cookie, uid: tinyid, uidKey: credential.uidKey, utype: credential.utype }),
      refresh: "",
      expires: 0,
      accountId: nick || tinyid,
      uid: tinyid,
    }
    if (persist) await persist(result).catch(() => {})
    return result
  } catch (error) {
    if (signal?.aborted) return { type: "failed", error: "登录已取消（本地策略）" }
    return { type: "failed", error: String(error?.message ?? error) }
  } finally {
    try {
      browser?.close()
    } catch {}
    try {
      await launched.stop()
    } catch {}
  }
}

export function loginMethods({ fetchImpl, persist = null } = {}) {
  return [
    {
      type: "oauth",
      label: "浏览器登录",
      async authorize() {
        return {
          url: LOGIN_URL,
          opened: true,
          method: "auto",
          instructions: `会打开登录窗口，请在窗口内完成 ${NAME} 登录。`,
          async callback(_value, { signal } = {}) {
            return browserLogin({ signal, fetchImpl, persist })
          },
        }
      },
    },
  ]
}
