import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import TdocsPlugin, { _internal } from "../index.mjs"
import { PROVIDER, PROVIDERS, NAME, WEBSITE, BASE_URL, SESSION_HEADER } from "../src/manifest.mjs"
import { DEEPSEEK_MODEL_ID, DEEPSEEK_PRO_MODEL_ID, MODEL_ID, providerModels } from "../src/models.mjs"

const CREDENTIAL = { cookie: "uid=1; uid_key=2; utype=qq; TOK=0123456789abcdef", uid: "1", uidKey: "2", utype: "qq" }

function getAuth() {
  return { access: JSON.stringify(CREDENTIAL) }
}

function sseText(events) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")
}

test("manifest 从 package.json 读取渠道元数据", () => {
  assert.equal(PROVIDER, "tdocs")
  assert.deepEqual(PROVIDERS, ["tdocs"])
  assert.equal(NAME, "腾讯文档")
  assert.equal(WEBSITE, "https://docs.qq.com")
  assert.equal(BASE_URL, "https://docs.qq.com")
})

test("config 写入清单里的 name 与 website，并保留已有 website", async () => {
  const hooks = await TdocsPlugin({})
  const cfg = {}
  hooks.config(cfg)
  assert.equal(cfg.provider[PROVIDER].name, NAME)
  assert.equal(cfg.provider[PROVIDER].website, WEBSITE)
  const existing = { provider: { [PROVIDER]: { website: "https://user.example" } } }
  hooks.config(existing)
  assert.equal(existing.provider[PROVIDER].website, "https://user.example")
  assert.equal(existing.provider[PROVIDER].name, NAME)
})

test("provider.models 返回默认、固定与 pro 三个真实 id 条目", async () => {
  const hooks = await TdocsPlugin({})
  const models = await hooks.provider.models()
  assert.deepEqual(Object.keys(models), [MODEL_ID, DEEPSEEK_MODEL_ID, DEEPSEEK_PRO_MODEL_ID])
  assert.equal(MODEL_ID, "hy4-flash-free")
  assert.equal(DEEPSEEK_MODEL_ID, "deepseek-v4.1-flash")
  assert.equal(DEEPSEEK_PRO_MODEL_ID, "deepseek-v4-pro")
  const entry = models[MODEL_ID]
  assert.equal(entry.id, MODEL_ID)
  assert.equal(entry.name, "Hy4 flash Free")
  assert.equal(entry.free, true)
  assert.deepEqual(entry.limit, { context: 1000000, output: 40000 })
  assert.deepEqual(entry.modalities, { input: ["text", "image"], output: ["text"] })
  assert.equal(entry.tool_call, true)
  assert.deepEqual(entry.capabilities, {
    reasoning: true,
    input: { text: true, image: true, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
    toolcall: true,
  })
  const pinned = models[DEEPSEEK_MODEL_ID]
  assert.equal(pinned.id, DEEPSEEK_MODEL_ID)
  assert.equal(pinned.name, "DeepSeek V4.1 Flash")
  assert.equal("free" in pinned, false)
  assert.deepEqual(pinned.limit, { context: 1000000, output: 40000 })
  assert.deepEqual(pinned.modalities, { input: ["text", "image"], output: ["text"] })
  assert.equal(pinned.tool_call, true)
  assert.deepEqual(pinned.capabilities, entry.capabilities)
  const pro = models[DEEPSEEK_PRO_MODEL_ID]
  assert.equal(pro.id, DEEPSEEK_PRO_MODEL_ID)
  assert.equal(pro.name, "DeepSeek V4 Pro")
  assert.equal("free" in pro, false)
  assert.deepEqual(pro.limit, { context: 1000000, output: 40000 })
  assert.deepEqual(pro.modalities, { input: ["text", "image"], output: ["text"] })
  assert.equal(pro.tool_call, true)
  assert.deepEqual(pro.capabilities, entry.capabilities)
  assert.equal(entry.capabilities.reasoning, true)
  assert.equal(entry.capabilities.toolcall, true)
  assert.deepEqual(providerModels(), models)
  for (const rejected of ["deepseek-v4.1", "deepseek-v4-flash", "hy4", "hy4-flash", "hunyuan-turbos", "hunyuan-2.0"]) {
    assert.equal(models[rejected], undefined)
  }
})

test("登录只提供浏览器登录，入口来自清单 api", async () => {
  const hooks = await TdocsPlugin({})
  const labels = hooks.auth.methods.map((method) => method.label)
  assert.deepEqual(labels, ["浏览器登录"])
  const authorization = await hooks.auth.methods[0].authorize()
  assert.equal(authorization.url, "https://docs.qq.com/desktop")
  assert.equal(authorization.method, "auto")
  assert.match(authorization.instructions, new RegExp(NAME))
})

test("chat.headers 注入 session 头", async () => {
  const hooks = await TdocsPlugin({})
  const output = {}
  await hooks["chat.headers"]({ sessionID: "conv-1" }, output)
  assert.equal(output.headers[SESSION_HEADER], "conv-1")
  const untouched = {}
  await hooks["chat.headers"]({}, untouched)
  assert.deepEqual(untouched, {})
})

test("loader 拒绝非 chat/completions 路径", async () => {
  const hooks = await TdocsPlugin({}, { fetch: async () => new Response("{}", { status: 200 }) })
  const loaded = await hooks.auth.loader(getAuth)
  assert.equal(loaded.baseURL, BASE_URL)
  assert.equal(loaded.apiKey, "no-auth")
  const response = await loaded.fetch(new Request("https://docs.qq.com/v1/models"))
  assert.equal(response.status, 404)
  const payload = await response.json()
  assert.match(payload.error.message, /只支持 chat\/completions/)
})

test("loader 把请求转给 chatResponse 并带 x-tdocs-session 对应的 thread 复用", async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) })
    return new Response(sseText([
      { type: "RUN_STARTED", threadId: "t1" },
      { type: "TEXT_MESSAGE_CONTENT", delta: "答" },
      { type: "RUN_FINISHED" },
    ]), { status: 200, headers: { "content-type": "text/event-stream" } })
  }
  const hooks = await TdocsPlugin({}, { fetch: fetchImpl })
  const loaded = await hooks.auth.loader(getAuth)
  const request = new Request("https://docs.qq.com/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", [SESSION_HEADER]: "conv-1" },
    body: JSON.stringify({ model: "unknown-model", stream: true, messages: [{ role: "user", content: "你好" }] }),
  })
  const response = await loaded.fetch(request)
  const text = await response.text()
  assert.match(text, /"content":"答"/)
  const url = new URL(calls[0].url)
  assert.equal(url.pathname, "/api/v6/agentgateway/chat")
  assert.equal(url.searchParams.get("xsrf"), "0123456789abcdef")
  assert.equal(calls[0].body.xsrf, "0123456789abcdef")
  assert.equal(calls[0].body.thread_id, "")
  assert.equal(calls[0].body.contexts[0].channel, "home")
})

test("loader 对未知模型原样请求，不本地拒绝", async () => {
  const bodies = []
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body))
    return new Response(sseText([{ type: "TEXT_MESSAGE_CONTENT", delta: "ok" }, { type: "RUN_FINISHED" }]), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })
  }
  const hooks = await TdocsPlugin({}, { fetch: fetchImpl })
  const loaded = await hooks.auth.loader(getAuth)
  const response = await loaded.fetch(new Request("https://docs.qq.com/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "not-in-catalog", messages: [{ role: "user", content: "hi" }] }),
  }))
  assert.equal(response.status, 200)
  assert.equal(bodies.length, 1)
  assert.deepEqual(bodies[0].model, { model_id: "not-in-catalog" })
})

test("usage 汇总额度窗口、余额与套餐名", async () => {
  const fetchImpl = async (url) => {
    const pathname = new URL(String(url)).pathname
    if (pathname === "/v2/vipcenter/aitoken/get-v2") {
      return new Response(JSON.stringify({
        retcode: 0,
        result: {
          documentRemainingDisplay: "60.00",
          documentIdentity: { remainingDisplay: "0.00", cycleGrantDisplay: "" },
          documentPurchased: { remainingDisplay: "0.00", cycleGrantDisplay: "" },
          documentTask: { remainingDisplay: "60.00", cycleGrantDisplay: "" },
          combinedRemainingDisplay: "",
          buddyOneResourceSummary: null,
        },
      }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (pathname === "/cgi-bin/online_docs/user_info") {
      return new Response(JSON.stringify({ tinyid: "1", nick: "文档用户", vip: JSON.stringify({ vip_level: 1 }) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    if (pathname === "/api/vipcenter/info/all") {
      return new Response(JSON.stringify({ retcode: 0, result: { all: { info: { vip_level: 3 } } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    return new Response("{}", { status: 404 })
  }
  const hooks = await TdocsPlugin({}, { fetch: fetchImpl })
  const usage = await hooks.auth.usage(getAuth)
  assert.deepEqual(usage.windows, [{ name: "任务积分", balance: 60, balanceText: "60.00", unit: "积分" }])
  assert.equal(usage.balance, "60.00")
  assert.equal(usage.plan, "免费版")
  assert.equal(usage.error, undefined)
  assert.equal(usage.actions, undefined)
})

test("usage 在卡片动作开关打开时追加导出与做任务动作", async () => {
  const fetchImpl = async (url) => {
    const pathname = new URL(String(url)).pathname
    if (pathname === "/v2/vipcenter/aitoken/get-v2") {
      return new Response(JSON.stringify({ retcode: 0, result: { documentTask: { remainingDisplay: "1.00" } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    return new Response(JSON.stringify({ retcode: 0, result: {} }), { status: 200, headers: { "content-type": "application/json" } })
  }
  const hooks = await TdocsPlugin({ magpie: { cardActions: true } }, { fetch: fetchImpl })
  const usage = await hooks.auth.usage(getAuth)
  assert.deepEqual(usage.actions.map((action) => action.id), ["export-accounts", "run-tasks"])
  assert.equal(usage.actions[1].label, "立即做任务")
})

test("usage 把 11007 映射成上游原文错误", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ retcode: 11007, msg: "非法请求" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
  const hooks = await TdocsPlugin({}, { fetch: fetchImpl })
  const usage = await hooks.auth.usage(getAuth)
  assert.equal(usage.error, "非法请求")
  assert.deepEqual(usage.windows, [])
})

test("usage 在 439907 时标记 kept 并保留上游文案", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ retcode: 439907, msg: "" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
  const hooks = await TdocsPlugin({}, { fetch: fetchImpl })
  const usage = await hooks.auth.usage(getAuth)
  assert.equal(usage.signIn, "kept")
  assert.equal(usage.error, "用户积分不足，无法执行操作")
})

test("usage 在 439902 时标记 expired 并保留上游文案", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ retcode: 439902, msg: "登录已失效" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
  const hooks = await TdocsPlugin({}, { fetch: fetchImpl })
  const usage = await hooks.auth.usage(getAuth)
  assert.equal(usage.error, "登录已失效")
  assert.equal(usage.signIn, "expired")
})

test("usage 在未登录时返回空窗口", async () => {
  const hooks = await TdocsPlugin({})
  const usage = await hooks.auth.usage(async () => ({}))
  assert.equal(usage.error, "未登录（本地策略）")
  assert.deepEqual(usage.windows, [])
})

test("usage 在裸 401 时不再强写 signIn", async () => {
  const fetchImpl = async () => new Response("未授权", { status: 401 })
  const hooks = await TdocsPlugin({}, { fetch: fetchImpl })
  const usage = await hooks.auth.usage(getAuth)
  assert.equal(usage.signIn, undefined)
  assert.deepEqual(usage.windows, [])
})

test("action 导出账号文件到 Downloads", async () => {
  const home = mkdtempSync(join(tmpdir(), "magpie-tdocs-test-"))
  try {
    mkdirSync(join(home, ".config", "magpie"), { recursive: true })
    writeFileSync(join(home, ".config", "magpie", "plugin-auth.json"), JSON.stringify({
      "tdocs#文档用户": { accountId: "文档用户", access: JSON.stringify(CREDENTIAL) },
    }))
    const hooks = await TdocsPlugin({}, { homeDirectory: home })
    const result = await hooks.auth.action(getAuth, null, { id: "export-accounts" })
    assert.match(result.message, /已导出 1 个账号/)
    assert.match(result.message, /含有效登录凭据/)
    const files = readdirSync(join(home, "Downloads")).filter((file) => new RegExp(`^magpie-${PROVIDER}-accounts-\\d{8}-\\d{6}\\.json$`).test(file))
    assert.equal(files.length, 1)
    assert.ok(existsSync(join(home, "Downloads", files[0])))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("action 对未知动作返回说明", async () => {
  const hooks = await TdocsPlugin({})
  const result = await hooks.auth.action(getAuth, null, { id: "unknown" })
  assert.match(result.message, /未知动作/)
})

test("credentialOf 解析 oauth access 字符串", () => {
  assert.deepEqual(_internal.credentialOf({ access: JSON.stringify(CREDENTIAL) }), CREDENTIAL)
  assert.equal(_internal.credentialOf({}), null)
  assert.equal(_internal.credentialOf({ access: "not-json" }), null)
})

test("登录成功后立即写入账号库，字段形状与宿主要求一致", async () => {
  const calls = []
  const client = { auth: { set: async (options) => { calls.push(options); return { data: true } } } }
  const result = { access: "{\"cookie\":\"a\"}", refresh: "", expires: 0, accountId: "昵称", uid: "u1" }
  await _internal.persistSignInWith(client, "tdocs", result)
  assert.deepEqual(calls[0], {
    path: { id: "tdocs" },
    body: { type: "oauth", access: result.access, refresh: "", expires: 0, accountId: "昵称", uid: "u1" },
  })
  await _internal.persistSignInWith(undefined, "tdocs", result)
})
