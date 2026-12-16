import test from "node:test"
import assert from "node:assert/strict"
import {
  buildCookieHeader,
  businessErrorOf,
  checkJsonResponse,
  generateXsrf,
  parseCookiePairs,
  xsrfOfCookie,
  apiGet,
  apiPost,
  uploadImage,
} from "../src/http.mjs"
import { USER_AGENT } from "../src/manifest.mjs"

test("buildCookieHeader 去掉重复名并只保留一个 TOK", () => {
  const header = buildCookieHeader("uid=1; uid=2; TOK=aaaaaaaa; utype=qq; TOK=bbbbbbbb", "cccccccc")
  assert.equal(header, "uid=1; TOK=cccccccc; utype=qq")
  assert.equal(header.split("TOK=").length - 1, 1)
})

test("buildCookieHeader 没有 TOK 时补在末尾", () => {
  assert.equal(buildCookieHeader("uid=1; uid_key=2", "deadbeef"), "uid=1; uid_key=2; TOK=deadbeef")
})

test("buildCookieHeader 空 cookie 只留 TOK", () => {
  assert.equal(buildCookieHeader("", "0a1b2c3d"), "TOK=0a1b2c3d")
})

test("parseCookiePairs 忽略空段与无等号段", () => {
  assert.deepEqual(parseCookiePairs(" a=1 ;; b=2=3 ; broken "), [{ name: "a", value: "1" }, { name: "b", value: "2=3" }])
})

test("xsrfOfCookie 取第一个非空 TOK", () => {
  assert.equal(xsrfOfCookie("TOK=0123456789abcdef; uid=1"), "0123456789abcdef")
  assert.equal(xsrfOfCookie("TOK=; TOK=ffffffff; uid=1"), "ffffffff")
  assert.equal(xsrfOfCookie("uid=1"), "")
})

test("generateXsrf 生成 8 位小写 hex", () => {
  for (let index = 0; index < 200; index += 1) assert.match(generateXsrf(), /^[0-9a-f]{8}$/)
})

test("业务错误码映射", () => {
  const cases = [
    [439902, 401],
    [439903, 403],
    [439904, 502],
    [439905, 400],
    [439906, 429],
    [439907, 402],
    [439923, 404],
    [439966, 400],
    [11007, 400],
    [12100, 401],
    [11510, 404],
    [11607, 400],
    [11000, 502],
  ]
  for (const [retcode, status] of cases) assert.equal(businessErrorOf({ retcode, msg: "" }).status, status)
  assert.equal(businessErrorOf({ retcode: 0, msg: "成功" }), null)
  assert.equal(businessErrorOf(null), null)
})

test("12100 尚未登录映射 401 expired，11510/11607 不标记登录失效", () => {
  const notLoggedIn = businessErrorOf({ retcode: 12100, msg: "尚未登录" })
  assert.equal(notLoggedIn.status, 401)
  assert.equal(notLoggedIn.signIn, "expired")
  assert.equal(notLoggedIn.message, "尚未登录")
  const missingRuntime = businessErrorOf({ retcode: 11510, msg: "runtime not found" })
  assert.equal(missingRuntime.status, 404)
  assert.equal(missingRuntime.signIn, "")
  assert.equal(missingRuntime.message, "runtime not found")
  const missingMessages = businessErrorOf({ retcode: 11607, msg: "messages is required" })
  assert.equal(missingMessages.status, 400)
  assert.equal(missingMessages.signIn, "")
  assert.equal(missingMessages.message, "messages is required")
})

test("11007 映射 400 且用上游原文，不带 signIn", () => {
  const illegal = businessErrorOf({ retcode: 11007, msg: "非法请求" })
  assert.equal(illegal.status, 400)
  assert.equal(illegal.message, "非法请求")
  assert.equal(illegal.signIn, "")
  const quota = businessErrorOf({ retcode: 439907 })
  assert.equal(quota.status, 402)
  assert.equal(quota.signIn, "kept")
  assert.equal(quota.message, "用户积分不足，无法执行操作")
})

test("439902 标记登录失效，439903/439905/439906 按客户端业务码映射", () => {
  const expired = businessErrorOf({ retcode: 439902, msg: "登录已失效" })
  assert.equal(expired.status, 401)
  assert.equal(expired.signIn, "expired")
  assert.equal(expired.message, "登录已失效")
  const cases = [
    [439903, 403, "没有该会话的访问权限"],
    [439905, 400, "请求参数有误,请检查后重试"],
    [439906, 429, "操作过于频繁,请稍后再试"],
    [439923, 404, "所选模型不存在或未开放"],
    [439966, 400, "对话内容超出模型上限"],
  ]
  for (const [retcode, status, message] of cases) {
    const error = businessErrorOf({ retcode, msg: message })
    assert.equal(error.status, status)
    assert.equal(error.message, message)
    assert.equal(error.signIn, "")
  }
  const tokenFailure = businessErrorOf({ retcode: 439904, msg: "" })
  assert.equal(tokenFailure.status, 502)
  assert.equal(tokenFailure.signIn, "")
  assert.equal(tokenFailure.message, "获取登录凭证失败,请稍后重试")
})

test("checkJsonResponse 对非 2xx 保留上游原文前 300 字符", async () => {
  const html = `<html>${"a".repeat(400)}</html>`
  const failure = await checkJsonResponse(new Response(html, { status: 500, headers: { "content-type": "text/html" } })).catch((error) => error)
  assert.equal(failure.status, 500)
  assert.ok(failure.message.includes("HTTP 500"))
  assert.ok(failure.message.includes(html.slice(0, 300)))
  assert.ok(!failure.message.includes("a".repeat(301)))

  const snippet = await checkJsonResponse(new Response(JSON.stringify({ retcode: 11007, msg: "非法请求" }), {
    status: 400,
    headers: { "content-type": "application/json" },
  })).catch((error) => error)
  assert.equal(snippet.status, 400)
  assert.match(snippet.message, /非法请求/)
})

test("未知 retcode 返回 502 并带 retcode 与 msg", () => {
  const error = businessErrorOf({ retcode: 55555, msg: "服务异常" })
  assert.equal(error.status, 502)
  assert.equal(error.message, "retcode 55555：服务异常")
})

test("apiPost 让 TOK、query xsrf、body xsrf 三处同值并使用 cookie 里的 TOK", async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }
  const credential = { cookie: "uid=1; uid_key=2; utype=qq; TOK=0123456789abcdef" }
  await apiPost("https://docs.qq.com/api/v6/agentgateway/chat", { thread_id: "" }, credential, { fetchImpl })
  const request = seen[0]
  const tok = new URL(request.url).searchParams.get("xsrf")
  assert.equal(tok, "0123456789abcdef")
  assert.equal(JSON.parse(request.init.body).xsrf, tok)
  assert.match(request.init.headers.cookie, /(^|; )TOK=0123456789abcdef(;|$)/)
  assert.equal(request.init.headers.cookie.split("TOK=").length - 1, 1)
  assert.equal(request.init.headers.origin, "https://docs.qq.com")
  assert.equal(request.init.headers["user-agent"], USER_AGENT)
})

test("apiPost 无 TOK 时生成 8 位 hex 并写入三处", async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }
  await apiPost("https://docs.qq.com/v2/vipcenter/aitoken/get-v2", {}, { cookie: "uid=1" }, { fetchImpl })
  const tok = new URL(seen[0].url).searchParams.get("xsrf")
  assert.match(tok, /^[0-9a-f]{8}$/)
  assert.equal(JSON.parse(seen[0].init.body).xsrf, tok)
  assert.match(seen[0].init.headers.cookie, new RegExp(`(^|; )TOK=${tok}(;|$)`))
})

test("apiGet 只带 query xsrf 与 cookie", async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }
  await apiGet("https://docs.qq.com/cgi-bin/online_docs/user_info?get_vip_info=1", { cookie: "uid=1; TOK=aa11bb22" }, { fetchImpl })
  const url = new URL(seen[0].url)
  assert.equal(url.searchParams.get("get_vip_info"), "1")
  assert.equal(url.searchParams.get("xsrf"), "aa11bb22")
  assert.equal(seen[0].init.body, undefined)
  assert.equal(seen[0].init.method, "GET")
  assert.equal(seen[0].init.headers["content-type"], undefined)
})

test("uploadImage 用 multipart 字段 file，默认 image/png 并解析 url", async () => {
  let seen = null
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), init }
    return new Response(JSON.stringify({ retcode: 0, url: "https://docimg.example/a.png?w=1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }
  const imageUrl = await uploadImage(Buffer.from("xy"), "", { cookie: "uid=1; TOK=aa11bb22" }, { fetchImpl })
  assert.equal(imageUrl, "https://docimg.example/a.png?w=1")
  const url = new URL(seen.url)
  assert.equal(url.pathname, "/v1/image/upload")
  assert.equal(url.searchParams.get("usage"), "5")
  assert.equal(url.searchParams.get("xsrf"), "aa11bb22")
  assert.equal(seen.init.method, "POST")
  assert.equal(seen.init.headers["content-type"], undefined)
  assert.match(seen.init.headers.cookie, /TOK=aa11bb22/)
  const file = seen.init.body.get("file")
  assert.equal(file.type, "image/png")
  assert.equal(file.name, "image.png")
})

test("uploadImage 按 mime 推断文件名并兼容 result.url", async () => {
  let seen = null
  const fetchImpl = async (_url, init) => {
    seen = init
    return new Response(JSON.stringify({ retcode: 0, result: { url: "https://cdn.example/x.jpg" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }
  const imageUrl = await uploadImage(Buffer.from("x"), "image/jpeg", { cookie: "uid=1" }, { fetchImpl })
  assert.equal(imageUrl, "https://cdn.example/x.jpg")
  const file = seen.body.get("file")
  assert.equal(file.type, "image/jpeg")
  assert.equal(file.name, "image.jpg")
})

test("uploadImage 非 2xx 保留原文并按状态返回", async () => {
  const fetchImpl = async () => new Response("bad gateway", { status: 502, headers: { "content-type": "text/plain" } })
  await assert.rejects(
    () => uploadImage(Buffer.from("x"), "image/png", { cookie: "uid=1" }, { fetchImpl }),
    (error) => error.status === 502 && /bad gateway/.test(error.message),
  )
})

test("uploadImage 业务错误按现有映射返回", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ retcode: 11007, msg: "非法请求" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
  await assert.rejects(
    () => uploadImage(Buffer.from("x"), "image/png", { cookie: "uid=1" }, { fetchImpl }),
    (error) => error.status === 400 && error.message === "非法请求",
  )
})
