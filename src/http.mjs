import { randomBytes } from "node:crypto"
import { PATHS } from "./config.mjs"
import { BASE_URL, NAME, USER_AGENT } from "./manifest.mjs"

const RETCODE_STATUS = Object.freeze({
  11007: 400,
  11510: 404,
  11607: 400,
  12100: 401,
  439902: 401,
  439903: 403,
  439904: 502,
  439905: 400,
  439906: 429,
  439907: 402,
  439923: 404,
  439966: 400,
})

const RETCODE_TEXT = Object.freeze({
  11007: "非法请求",
  11510: "runtime not found",
  11607: "messages is required",
  12100: "尚未登录",
  439902: "登录已失效,请重新登录后重试",
  439903: "没有该会话的访问权限",
  439904: "获取登录凭证失败,请稍后重试",
  439905: "请求参数有误,请检查后重试",
  439906: "操作过于频繁,请稍后再试",
  439907: "用户积分不足，无法执行操作",
  439923: "所选模型不存在或未开放",
  439966: "对话内容超出模型上限",
})

const SIGN_IN_EXPIRED_RETCODES = new Set([12100, 439902])
const SIGN_IN_KEPT_RETCODES = new Set([439907])

const LOGIN_EXPIRED_EVIDENCE =
  /12100|尚未登录|未登录|登录(?:已|状态)?(?:失效|过期)|请重新登录|登录态过期|session\s+(?:expired|invalid)|token\s+(?:expired|invalid)|invalid\s+(?:token|session|cookie)|authentication required/i

export function hasLoginExpiredEvidence(payload, text = "") {
  const source = text || (payload == null ? "" : typeof payload === "string" ? payload : JSON.stringify(payload))
  return LOGIN_EXPIRED_EVIDENCE.test(String(source ?? ""))
}

export class UpstreamError extends Error {
  constructor(message, { status = 502, retcode = null, signIn = "" } = {}) {
    super(message)
    this.name = "UpstreamError"
    this.status = status
    this.retcode = retcode
    this.signIn = signIn
  }
}

export function generateXsrf() {
  return randomBytes(4).toString("hex")
}

export function parseCookiePairs(cookieString) {
  const pairs = []
  for (const segment of String(cookieString ?? "").split(";")) {
    const trimmed = segment.trim()
    if (!trimmed) continue
    const separator = trimmed.indexOf("=")
    if (separator <= 0) continue
    const name = trimmed.slice(0, separator).trim()
    if (!name) continue
    pairs.push({ name, value: trimmed.slice(separator + 1) })
  }
  return pairs
}

export function xsrfOfCookie(cookieString) {
  for (const pair of parseCookiePairs(cookieString)) {
    if (pair.name === "TOK" && pair.value) return pair.value
  }
  return ""
}

export function xsrfOfCredential(credential) {
  return xsrfOfCookie(credential?.cookie) || generateXsrf()
}

export function buildCookieHeader(cookieString, tok) {
  const tokValue = String(tok ?? "")
  const names = new Set()
  const parts = []
  let tokWritten = false
  for (const pair of parseCookiePairs(cookieString)) {
    if (pair.name === "TOK") {
      if (tokWritten) continue
      tokWritten = true
      parts.push(`TOK=${tokValue}`)
      continue
    }
    if (names.has(pair.name)) continue
    names.add(pair.name)
    parts.push(`${pair.name}=${pair.value}`)
  }
  if (!tokWritten) parts.push(`TOK=${tokValue}`)
  return parts.join("; ")
}

function requestHeaders(credential, tok, accept, hasBody) {
  const headers = {
    accept,
    origin: BASE_URL,
    referer: `${BASE_URL}/`,
    "user-agent": USER_AGENT,
    cookie: buildCookieHeader(credential?.cookie, tok),
  }
  if (hasBody) headers["content-type"] = "application/json"
  return headers
}

async function performRequest(method, path, body, credential, { signal, fetchImpl = fetch, accept = "application/json, text/plain" } = {}) {
  const tok = xsrfOfCredential(credential)
  const url = new URL(path)
  url.searchParams.set("xsrf", tok)
  const request = {
    method,
    headers: requestHeaders(credential, tok, accept, body !== undefined),
    signal,
  }
  if (body !== undefined) request.body = JSON.stringify({ ...body, xsrf: tok })
  try {
    return await fetchImpl(url, request)
  } catch (error) {
    if (error?.name === "AbortError") throw new UpstreamError("请求已取消（本地策略）", { status: 499 })
    throw new UpstreamError(`连接 ${NAME} 失败：${error?.message ?? error}`, { status: 502 })
  }
}

export async function apiPost(path, body, credential, options = {}) {
  return performRequest("POST", path, body ?? {}, credential, options)
}

export async function apiGet(path, credential, options = {}) {
  return performRequest("GET", path, undefined, credential, options)
}

export function retcodeOf(payload) {
  if (!payload || typeof payload !== "object") return null
  const raw = payload.retcode ?? payload.retCode ?? payload.cgicode ?? payload.code
  if (raw === undefined || raw === null || raw === "") return null
  const value = Number(raw)
  return Number.isInteger(value) ? value : null
}

export function businessErrorOf(payload) {
  const retcode = retcodeOf(payload)
  if (retcode === null || retcode === 0) return null
  const upstreamMessage = String(payload?.msg ?? payload?.message ?? "").trim()
  const fallbackMessage = RETCODE_TEXT[retcode] ?? `retcode ${retcode}`
  const status = RETCODE_STATUS[retcode] ?? 502
  const message = upstreamMessage || fallbackMessage
  return {
    retcode,
    status,
    message: status === 502 && upstreamMessage ? `retcode ${retcode}：${upstreamMessage}` : message,
    signIn: SIGN_IN_EXPIRED_RETCODES.has(retcode) ? "expired" : SIGN_IN_KEPT_RETCODES.has(retcode) ? "kept" : "",
  }
}

export async function jsonOf(response) {
  const text = await response.text()
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export async function checkJsonResponse(response) {
  const text = await response.text()
  let payload = null
  if (text.trim()) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  if (!response.ok) {
    const snippet = text.trim().slice(0, 300)
    const message = snippet ? `${NAME} 返回 HTTP ${response.status}：${snippet}` : `${NAME} 返回 HTTP ${response.status}`
    const signIn =
      response.status === 401 && hasLoginExpiredEvidence(payload, text)
        ? "expired"
        : response.status === 402
          ? "kept"
          : ""
    throw new UpstreamError(message, { status: response.status, signIn })
  }
  const business = businessErrorOf(payload)
  if (business) throw new UpstreamError(business.message, business)
  if (payload === null) throw new UpstreamError("上游返回的不是 JSON（本地策略）", { status: 502 })
  return payload
}

const IMAGE_MIME_DEFAULT = "image/png"
const IMAGE_EXTENSION_BY_MIME = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
})

function imageFileNameOf(mimeType) {
  return `image.${IMAGE_EXTENSION_BY_MIME[mimeType] ?? "png"}`
}

export async function uploadImage(bytes, mimeType, credential, { signal, fetchImpl = fetch } = {}) {
  const mime = String(mimeType ?? "").trim().toLowerCase() || IMAGE_MIME_DEFAULT
  const tok = xsrfOfCredential(credential)
  const url = new URL(PATHS.IMAGE_UPLOAD)
  url.searchParams.set("usage", "5")
  url.searchParams.set("xsrf", tok)
  const form = new FormData()
  form.append("file", new Blob([bytes], { type: mime }), imageFileNameOf(mime))
  let response
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        origin: BASE_URL,
        referer: `${BASE_URL}/`,
        cookie: buildCookieHeader(credential?.cookie, tok),
      },
      body: form,
      signal,
    })
  } catch (error) {
    if (error?.name === "AbortError") throw new UpstreamError("请求已取消（本地策略）", { status: 499 })
    throw new UpstreamError(`连接 ${NAME} 失败：${error?.message ?? error}`, { status: 502 })
  }
  const payload = await checkJsonResponse(response)
  const imageUrl = String(payload?.url ?? payload?.result?.url ?? "").trim()
  if (!imageUrl) throw new UpstreamError("上游上传图片没有返回 url（本地策略）", { status: 502 })
  return imageUrl
}
