import test from "node:test"
import assert from "node:assert/strict"
import {
  LOGIN_URL,
  cookieStringOf,
  credentialOfCookies,
  hasLoginCookie,
  isDocsCookie,
  loginMethods,
} from "../src/login.mjs"
import { NAME } from "../src/manifest.mjs"

test("登录入口唯一且来自清单 api", () => {
  assert.equal(LOGIN_URL, "https://docs.qq.com/desktop")
})

test("cookie 域过滤只接受 docs.qq.com 与 qq.com", () => {
  assert.equal(isDocsCookie({ name: "DOC_SID", domain: ".docs.qq.com" }), true)
  assert.equal(isDocsCookie({ name: "uid", domain: "docs.qq.com" }), true)
  assert.equal(isDocsCookie({ name: "SID", domain: ".qq.com" }), true)
  assert.equal(isDocsCookie({ name: "x", domain: "" }), true)
  assert.equal(isDocsCookie({ name: "x", domain: ".gtimg.com" }), false)
  assert.equal(isDocsCookie({ name: "x", domain: ".weixin.qq.com" }), false)
})

test("登录完成判定接受 DOC_SID、SID 或 uid+uid_key", () => {
  assert.equal(hasLoginCookie([{ name: "DOC_SID" }]), true)
  assert.equal(hasLoginCookie([{ name: "SID" }]), true)
  assert.equal(hasLoginCookie([{ name: "uid" }, { name: "uid_key" }]), true)
  assert.equal(hasLoginCookie([{ name: "uid" }]), false)
  assert.equal(hasLoginCookie([]), false)
})

test("cookie 串按名去重，TOK 放在最前且只留一个", () => {
  assert.equal(cookieStringOf([
    { name: "uid", value: "1" },
    { name: "uid", value: "2" },
    { name: "TOK", value: "aa" },
    { name: "TOK", value: "bb" },
  ]), "TOK=aa; uid=1")
})

test("多个 TOK 时优先取 docs.qq.com 域，其次 .qq.com", () => {
  const cookieWithDocs = cookieStringOf([
    { name: "TOK", value: "randomqq", domain: ".qq.com" },
    { name: "TOK", value: "serverdocs", domain: ".docs.qq.com" },
    { name: "uid", value: "u1", domain: ".docs.qq.com" },
  ])
  assert.equal(cookieWithDocs, "TOK=serverdocs; uid=u1")
  assert.equal(cookieWithDocs.split("TOK=").length - 1, 1)

  const cookieWithRoot = cookieStringOf([
    { name: "TOK", value: "narrow", domain: "docs.qq.com" },
    { name: "TOK", value: "broad", domain: "qq.com" },
  ])
  assert.equal(cookieWithRoot, "TOK=narrow")

  const cookieWithoutDomain = cookieStringOf([
    { name: "TOK", value: "first", domain: "" },
    { name: "TOK", value: "second", domain: ".weixin.qq.com" },
  ])
  assert.equal(cookieWithoutDomain, "TOK=first")
})

test("credentialOfCookies 生成登录凭据", () => {
  const credential = credentialOfCookies([
    { name: "DOC_SID", value: "sid" },
    { name: "uid", value: "u1" },
    { name: "uid_key", value: "k1" },
    { name: "utype", value: "qq" },
  ])
  assert.equal(credential.cookie, "DOC_SID=sid; uid=u1; uid_key=k1; utype=qq")
  assert.equal(credential.uidKey, "k1")
  assert.equal(credential.utype, "qq")
})

test("loginMethods 返回可用的浏览器登录", async () => {
  const methods = loginMethods()
  assert.equal(methods.length, 1)
  assert.equal(methods[0].type, "oauth")
  assert.equal(methods[0].label, "浏览器登录")
  const authorization = await methods[0].authorize()
  assert.equal(authorization.url, LOGIN_URL)
  assert.equal(authorization.opened, true)
  assert.equal(authorization.method, "auto")
  assert.match(authorization.instructions, new RegExp(NAME))
  assert.equal(typeof authorization.callback, "function")
})
