import { chatResponse, errorResponse } from "./src/chat.mjs"
import { PATHS } from "./src/config.mjs"
import { EXPORT_ACTION, exportAccountsAction } from "./src/export-accounts.mjs"
import { UpstreamError, apiGet, apiPost, checkJsonResponse, jsonOf } from "./src/http.mjs"
import { loginMethods } from "./src/login.mjs"
import { BASE_URL, ICON, NAME, PROVIDER, PROVIDERS, SESSION_HEADER, WEBSITE } from "./src/manifest.mjs"
import { providerModels } from "./src/models.mjs"
import { balanceTextOf, planFromUserInfoAndVipCenter, quotaWindowsOf } from "./src/quota.mjs"
import { RUN_TASKS_ACTION, RUN_TASKS_ACTION_ID, runTasks, taskResultMessage } from "./src/tasks.mjs"

function persistSignInWith(client, provider, result) {
  if (!client?.auth?.set) return Promise.resolve()
  return client.auth.set({
    path: { id: provider },
    body: {
      type: "oauth",
      access: result.access,
      refresh: result.refresh,
      expires: result.expires,
      accountId: result.accountId,
      uid: result.uid,
    },
  })
}

function credentialOf(auth) {
  const raw = auth?.access ?? auth?.key
  if (!raw) return null
  if (typeof raw === "object") return raw
  try {
    const parsed = JSON.parse(String(raw))
    return parsed && typeof parsed === "object" ? parsed : null
  } catch {
    return null
  }
}

function usageFailure(message, signIn = "") {
  return signIn ? { error: message, windows: [], signIn } : { error: message, windows: [] }
}

export async function TdocsPlugin(context = {}, options = {}) {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : fetch
  const homeDirectory = options?.homeDirectory
  const persistSignIn = async (result) => persistSignInWith(context?.client, PROVIDER, result)
  const withActions = (result) => {
    if (context?.magpie?.cardActions !== true) return result
    return { ...result, actions: [EXPORT_ACTION, RUN_TASKS_ACTION] }
  }

  return {
    id: PROVIDER,

    config(cfg) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {}
      cfg.provider[PROVIDER].name ??= NAME
      cfg.provider[PROVIDER].website ||= WEBSITE
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      methods: loginMethods({ fetchImpl, persist: persistSignIn }),

      async import() {
        return []
      },

      async loader(getAuth) {
        const auth = await getAuth()
        const credential = credentialOf(auth)
        if (!credential) return {}
        return {
          baseURL: BASE_URL,
          apiKey: "no-auth",
          headers: {},
          async fetch(input, init) {
            const request = input instanceof Request ? input : new Request(input, init)
            const url = new URL(request.url)
            if (!/\/chat\/completions\/?$/.test(url.pathname)) {
              return errorResponse(`只支持 chat/completions（本地策略），收到 ${url.pathname}`, 404)
            }
            let body
            try {
              body = await request.json()
            } catch {
              return errorResponse("请求体不是 JSON（本地策略）", 400)
            }
            const sessionId = String(request.headers.get(SESSION_HEADER) ?? "").trim()
            return chatResponse({ credential, body, signal: request.signal, sessionId, fetchImpl })
          },
        }
      },

      async usage(getAuth) {
        let auth
        try {
          auth = await getAuth()
        } catch {
          return withActions(usageFailure("登录状态不可用，请重新登录（本地策略）"))
        }
        const credential = credentialOf(auth)
        if (!credential) return withActions(usageFailure("未登录（本地策略）"))
        try {
          const [quotaResponse, vipCenterResponse, userInfoResponse] = await Promise.all([
            apiPost(PATHS.AITOKEN, {}, credential, { fetchImpl }),
            apiPost(PATHS.VIPCENTER_INFO, {}, credential, { fetchImpl }).catch(() => null),
            apiGet(`${PATHS.USER_INFO}?get_vip_info=1`, credential, { fetchImpl }).catch(() => null),
          ])
          const quotaPayload = await checkJsonResponse(quotaResponse)
          const vipCenterPayload = vipCenterResponse ? await jsonOf(vipCenterResponse).catch(() => null) : null
          const userInfoPayload = userInfoResponse ? await jsonOf(userInfoResponse).catch(() => null) : null
          const plan = planFromUserInfoAndVipCenter(userInfoPayload, vipCenterPayload)
          const result = { windows: quotaWindowsOf(quotaPayload) }
          const balance = balanceTextOf(quotaPayload)
          if (balance) result.balance = balance
          if (plan) result.plan = plan
          return withActions(result)
        } catch (error) {
          const message = error?.message ?? String(error)
          const signIn = error instanceof UpstreamError ? error.signIn : ""
          return withActions(usageFailure(message, signIn))
        }
      },

      async checkin(getAuth) {
        const auth = await getAuth()
        const credential = credentialOf(auth)
        if (!credential) throw new Error("未登录（本地策略）")
        const result = await runTasks(credential, { fetchImpl })
        const message = taskResultMessage(result)
        if (result.completed.length > 0 && result.earned > 0) {
          return { outcome: "claimed", credit: result.earned, message }
        }
        if (!result.hadPending && result.todayEarned > 0) {
          return { outcome: "claimed", credit: result.todayEarned, message }
        }
        return { outcome: "done", message }
      },

      async action(getAuth, _provider, { id, signal } = {}) {
        if (id === RUN_TASKS_ACTION_ID) {
          let auth
          try {
            auth = await getAuth()
          } catch {
            return { message: "登录状态不可用，请重新登录（本地策略）" }
          }
          const credential = credentialOf(auth)
          if (!credential) return { message: "未登录（本地策略）" }
          try {
            return { message: taskResultMessage(await runTasks(credential, { fetchImpl, signal })) }
          } catch (error) {
            return { message: `任务执行失败：${String(error?.message ?? error).slice(0, 280)}` }
          }
        }
        return exportAccountsAction({ id, providers: PROVIDERS, home: homeDirectory })
      },
    },

    provider: {
      id: PROVIDER,
      async models() {
        return providerModels()
      },
    },

    "chat.headers": async (input, output) => {
      const sessionId = String(input?.sessionID ?? "").trim()
      if (!sessionId) return
      output.headers ??= {}
      output.headers[SESSION_HEADER] = sessionId
    },
  }
}

export default TdocsPlugin
export const _internal = Object.freeze({ credentialOf, persistSignInWith })
