import test from "node:test"
import assert from "node:assert/strict"
import { buildCookieHeader, businessErrorOf, generateXsrf, parseCookiePairs } from "../src/http.mjs"
import { buildPrompt, chatResponse, _internal } from "../src/chat.mjs"
import { balanceTextOf, quotaWindowsOf } from "../src/quota.mjs"

const ITERATIONS = 600

function createRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function pick(random, list) {
  return list[Math.floor(random() * list.length)]
}

function randomHex(random, length) {
  let text = ""
  for (let index = 0; index < length; index += 1) text += Math.floor(random() * 16).toString(16)
  return text
}

test("不变量：任意 cookie 串经 buildCookieHeader 后 TOK 恰好一次且等于入参", () => {
  const random = createRandom(20261213)
  const names = ["uid", "uid_key", "utype", "wx_appid", "wx_openid", "DOC_SID", "SID", "TOK", "hashkey"]
  for (let round = 0; round < ITERATIONS; round += 1) {
    const count = 1 + Math.floor(random() * 9)
    const segments = []
    for (let index = 0; index < count; index += 1) {
      const name = pick(random, names)
      const value = random() < 0.15 ? "" : randomHex(random, 1 + Math.floor(random() * 16))
      segments.push(`${name}=${value}`)
    }
    const cookie = segments.join("; ")
    const tok = randomHex(random, random() < 0.5 ? 8 : 16)
    const pairs = parseCookiePairs(buildCookieHeader(cookie, tok))
    const tokPairs = pairs.filter((pair) => pair.name === "TOK")
    assert.equal(tokPairs.length, 1, `round ${round}: ${cookie}`)
    assert.equal(tokPairs[0].value, tok)
    const namesSeen = new Set()
    for (const pair of pairs) {
      if (pair.name === "TOK") continue
      assert.equal(namesSeen.has(pair.name), false, `round ${round}: duplicate ${pair.name}`)
      namesSeen.add(pair.name)
    }
    const firstValues = new Map()
    for (const pair of parseCookiePairs(cookie)) {
      if (pair.name === "TOK" || firstValues.has(pair.name)) continue
      firstValues.set(pair.name, pair.value)
    }
    for (const pair of pairs) {
      if (pair.name === "TOK") continue
      assert.equal(pair.value, firstValues.get(pair.name), `round ${round}: first value kept`)
    }
  }
})

test("不变量：generateXsrf 始终是 8 位小写 hex", () => {
  const pool = []
  for (let round = 0; round < ITERATIONS; round += 1) {
    const value = generateXsrf()
    assert.match(value, /^[0-9a-f]{8}$/)
    pool.push(value)
  }
  assert.ok(new Set(pool).size >= ITERATIONS - 5)
})

test("不变量：任意切块方式解析 SSE 结果一致", () => {
  const random = createRandom(99)
  for (let round = 0; round < ITERATIONS; round += 1) {
    const eventCount = Math.floor(random() * 6)
    const lineEnding = random() < 0.5 ? "\n" : "\r\n"
    let text = random() < 0.5 ? "\uFEFF" : ""
    if (random() < 0.4) text += `: ping${lineEnding}${lineEnding}`
    for (let index = 0; index < eventCount; index += 1) {
      const payload = { type: pick(random, ["TEXT_MESSAGE_CONTENT", "RUN_STARTED", "CUSTOM"]), delta: randomHex(random, 4), index }
      const json = JSON.stringify(payload)
      if (random() < 0.2) {
        const cut = 1 + Math.floor(random() * (json.length - 1))
        text += `data: ${json.slice(0, cut)}${lineEnding}data: ${json.slice(cut)}${lineEnding}${lineEnding}`
      } else {
        text += `${random() < 0.3 ? "event: message" + lineEnding : ""}data: ${json}${lineEnding}${lineEnding}`
      }
    }
    const baselineParser = _internal.createSseParser()
    const baseline = [...baselineParser.push(text), ...baselineParser.end()]
    const chunkedParser = _internal.createSseParser()
    const chunked = []
    let offset = 0
    while (offset < text.length) {
      const size = 1 + Math.floor(random() * 9)
      chunked.push(...chunkedParser.push(text.slice(offset, offset + size)))
      offset += size
    }
    chunked.push(...chunkedParser.end())
    assert.deepEqual(chunked, baseline, `round ${round}`)
  }
})

test("不变量：buildPrompt 以最后一条 user 结尾，并正确判断是否含历史", async () => {
  const random = createRandom(2026)
  for (let round = 0; round < ITERATIONS; round += 1) {
    const count = 1 + Math.floor(random() * 6)
    const messages = []
    for (let index = 0; index < count; index += 1) {
      const role = pick(random, ["system", "user", "assistant"])
      const text = random() < 0.2 ? "" : `t${Math.floor(random() * 1000)}`
      messages.push({ role, content: text })
    }
    if (!messages.some((message) => message.role === "user" && message.content)) {
      messages.push({ role: "user", content: "兜底提问" })
    }
    const result = await buildPrompt(messages)
    const turns = messages
      .map((message) => ({ role: message.role === "developer" ? "system" : message.role, text: message.content }))
      .filter((turn) => turn.text.trim())
    const lastUserIndex = turns.map((turn) => turn.role).lastIndexOf("user")
    const lastUserText = turns[lastUserIndex].text
    assert.equal(result.lastUserText, lastUserText, `round ${round}`)
    assert.ok(result.prompt.endsWith(lastUserText), `round ${round}`)
    const hasSystem = turns.some((turn) => turn.role === "system")
    assert.equal(result.historyIncluded, hasSystem || lastUserIndex > 0, `round ${round}`)
    if (!hasSystem && lastUserIndex === 0) assert.equal(result.prompt, lastUserText)
  }
})

test("不变量：额度窗口按发放量与剩余量判定余额窗口或已用条", () => {
  const random = createRandom(555)
  for (let round = 0; round < ITERATIONS; round += 1) {
    const remainingHundredths = Math.floor(random() * 50000)
    const remaining = remainingHundredths / 100
    const grantHundredths = random() < 0.3 ? 0 : Math.floor(random() * 50000)
    const grant = grantHundredths / 100
    const payload = {
      result: {
        documentIdentity: {
          remainingDisplay: remaining.toFixed(2),
          cycleGrantDisplay: grantHundredths === 0 ? "" : grant.toFixed(2),
        },
      },
    }
    const windows = quotaWindowsOf(payload)
    if (grant > 0) {
      assert.equal(windows.length, 1, `round ${round}`)
      const window = windows[0]
      assert.equal(window.name, "会员积分")
      assert.equal(window.limit, grant)
      assert.equal(window.unit, "积分")
      assert.equal(window.amount, Math.max(0, grant - remaining))
      assert.equal(window.used, Math.round((Math.max(0, grant - remaining) / grant) * 10000) / 100)
      assert.equal(window.balance, undefined)
      assert.equal(window.marker, window.used > 0 ? window.used : undefined)
      continue
    }
    if (remaining === 0) {
      assert.equal(windows.length, 0)
      continue
    }
    assert.equal(windows.length, 1, `round ${round}`)
    const window = windows[0]
    assert.equal(window.balanceText, remaining.toFixed(2))
    assert.equal(window.balance, remaining)
    assert.equal(window.unit, "积分")
    assert.equal(window.limit, undefined)
    assert.equal(window.used, undefined)
  }
})

test("不变量：合并口径可用且非空时才用合并余额", () => {
  const random = createRandom(777)
  for (let round = 0; round < ITERATIONS; round += 1) {
    const available = random() < 0.5
    const combined = random() < 0.3 ? "" : (Math.floor(random() * 100000) / 100).toFixed(2)
    const document = (Math.floor(random() * 100000) / 100).toFixed(2)
    const payload = {
      result: {
        combinedBalanceAvailable: available,
        combinedRemainingDisplay: combined,
        documentRemainingDisplay: document,
      },
    }
    const expected = available && combined !== "" ? combined : document
    assert.equal(balanceTextOf(payload), expected, `round ${round}`)
  }
})

test("不变量：已知业务错误码映射到固定 HTTP 状态", () => {
  const random = createRandom(31)
  const table = {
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
  }
  const text = {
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
  }
  const keepCodes = new Set([439907])
  const expiredCodes = new Set([12100, 439902])
  const codes = Object.keys(table).map(Number)
  for (let round = 0; round < ITERATIONS; round += 1) {
    const retcode = pick(random, codes)
    const message = random() < 0.5 ? "" : `msg${Math.floor(random() * 10)}`
    const error = businessErrorOf({ retcode, msg: message })
    assert.equal(error.status, table[retcode])
    assert.equal(error.retcode, retcode)
    const expectedSignIn = expiredCodes.has(retcode) ? "expired" : keepCodes.has(retcode) ? "kept" : ""
    assert.equal(error.signIn, expectedSignIn)
    if (message) assert.ok(error.message.endsWith(message))
    else assert.equal(error.message, text[retcode])
  }
})

test("不变量：不含 <tool_call> 的文本经解析器原样输出", () => {
  const random = createRandom(4242)
  for (let round = 0; round < ITERATIONS; round += 1) {
    const length = Math.floor(random() * 200)
    let text = ""
    for (let index = 0; index < length; index += 1) text += String.fromCharCode(32 + Math.floor(random() * 90))
    const parser = _internal.createToolCallTextParser()
    const events = []
    let offset = 0
    while (offset < text.length) {
      const size = 1 + Math.floor(random() * 9)
      events.push(...parser.push(text.slice(offset, offset + size)))
      offset += size
    }
    events.push(...parser.end())
    assert.equal(events.filter((event) => event.type === "text").map((event) => event.text).join(""), text, `round ${round}`)
    assert.equal(events.some((event) => event.type === "tool_call"), false)
  }
})

test("不变量：目录外模型 id 原样发给上游，不改写成本地默认模型", async () => {
  const random = createRandom(20261216)
  const prompt = {
    type: "function",
    function: { name: "read_file", description: "读取文件", parameters: { type: "object", properties: {} } },
  }
  for (let round = 0; round < ITERATIONS; round += 1) {
    const prefixed = random() < 0.5
    const id = `m${round}_${randomHex(random, 6)}`
    const asked = prefixed ? `tdocs/${id}` : id
    let sent = null
    const fetchImpl = async (_url, init) => {
      sent = JSON.parse(init.body)
      return new Response('data: {"type":"TEXT_MESSAGE_CONTENT","delta":"ok"}\n\ndata: {"type":"RUN_FINISHED"}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })
    }
    const response = await chatResponse({
      credential: { cookie: "TOK=0123456789abcdef" },
      body: { model: asked, stream: false, messages: [{ role: "user", content: "hi" }] },
      fetchImpl,
    })
    await response.text()
    assert.deepEqual(sent.model, { model_id: id }, `round ${round}`)
    const built = await buildPrompt([{ role: "user", content: `请求${round}` }], { tools: [prompt] })
    assert.equal(built.prompt.split(`用户请求：请求${round}`).length - 1, 1, `round ${round}`)
    assert.ok(built.prompt.startsWith("你是一个 JSON 格式转换器。"), `round ${round}`)
  }
})

test("不变量：多个合法 <tool_call> 标签按顺序解析", () => {
  const random = createRandom(9090)
  for (let round = 0; round < ITERATIONS; round += 1) {
    const tagCount = 1 + Math.floor(random() * 4)
    let text = ""
    let outside = ""
    const expected = []
    for (let index = 0; index < tagCount; index += 1) {
      const before = `t${round}_${index}`
      text += before
      outside += before
      const name = `tool_${Math.floor(random() * 5)}`
      const argumentsText = JSON.stringify({ index, value: randomHex(random, 4) })
      text += `<tool_call>${JSON.stringify({ name, arguments: JSON.parse(argumentsText) })}</tool_call>`
      expected.push({ name, arguments: argumentsText })
    }
    const tail = `tail${round}`
    text += tail
    outside += tail
    const parser = _internal.createToolCallTextParser()
    const events = []
    let offset = 0
    while (offset < text.length) {
      const size = 1 + Math.floor(random() * 13)
      events.push(...parser.push(text.slice(offset, offset + size)))
      offset += size
    }
    events.push(...parser.end())
    const calls = events.filter((event) => event.type === "tool_call").map((event) => event.call)
    assert.deepEqual(calls.map((call) => call.name), expected.map((item) => item.name), `round ${round}`)
    assert.deepEqual(calls.map((call) => call.arguments), expected.map((item) => item.arguments), `round ${round}`)
    assert.equal(events.filter((event) => event.type === "text").map((event) => event.text).join(""), outside, `round ${round}`)
  }
})
