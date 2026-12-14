# agentgateway 鉴权与请求头（逐层拆解）

本文件只描述 agentgateway 链路（`/api/v6/agentgateway/*`）以及与之共用请求栈的 AI 接口。所有结论为反编译实证，除非另注。

## 1. 请求栈

```
业务代码
  → globalDeps.httpRequest / globalDeps.sseRequest   （78.js:273-522，由宿主注入）
    → requestFactory.dispatch({url, method, data, header})  （deps/9.js:300-330）
      → 中间件链                                       （deps/18.js:3737-3771）
        1. 域名重写：相对 URL → https://docs.qq.com/...（deps/18.js:3739，469）
        2. URL 规范化（470）
        3. 缓存中间件（可跳过）
        4. cgi-bin 表单 content-type
        5. TOK/xsrf 注入（deps/18.js:8394-8418）
        6. 登录 Cookie 注入（deps/18.js:9721-9740）
        7. 测试环境 routeProxyCookie（deps/18.js:3819-3865）
        8. Cookie 对象序列化为字符串（deps/18.js:9653-9670）
        9. docType 转换（仅 handover）
       10. 性能埋点
       11. retcode 错误处理（deps/18.js:3762-3770）
       12. 日志（deps/18.js:9684-9700）
      → wx.request（deps/4.js:1339-1400）
```

## 2. 最终请求头

### SSE（chat / readstream）

代码显式设置：

```
Content-Type: application/json
Accept: text/event-stream
```

证据：`74.js:15346-15352`。

中间件追加：

```
Cookie: uid=<uid>; uid_key=<uidKey>; utype=wx; wx_appid=<...>; wx_openid=<...>; wx_unionid=<...>; TOK=<8hex>
```

URL 追加：

```
?xsrf=<8hex>
```

微信运行时追加（代码未设置，属推断）：

```
Referer: https://servicewechat.com/wxd45c635d754dbf59/<version>/page-frame.html
User-Agent: 微信小程序 UA
```

### 普通 JSON POST（history/cancel/runtimes/artifacts/feedback 等）

代码不传 header，`dispatch` 兜底为 `{}`（`deps/9.js:305-310`）；`wx.request` 对 object data 默认按 `application/json` 序列化（推断，微信行为）。Cookie 与 xsrf 同上。

## 3. Cookie 字段

| Cookie | 来源 | 说明 |
|---|---|---|
| `uid` | 登录态对象 `uid` | 文档用户 id |
| `uid_key` | 登录态对象 `uidKey` | 签名/校验键 |
| `utype` | 计算属性 | 微信/企微且非 QQ 环境为 `wx`，否则 `qq`（`deps/18.js:10678-10680`） |
| `wx_appid` | `wxUserInfo` | 微信小程序 appid |
| `wx_openid` | `wxUserInfo` | 微信 openid |
| `wx_unionid` | `wxUserInfo` | 微信 unionid |
| `TOK` | 每请求随机 hex（`Math.random().toString(16).slice(2,10)`，最多 8 位） | CSRF 双提交 |
| `txdoc_pwd_token` | 本地 storage | 加密文档口令，存在才带 |

证据：`deps/18.js:10646-10660`、`deps/18.js:9653-9670`。

## 4. CSRF 三处一致

同一随机值 `r` 同时写三处：

```
Cookie: TOK=r
URL:    ?xsrf=r
Body:   {"xsrf": r, ...}    // 仅当 data 是对象
```

证据：`deps/18.js:8394-8418`。

注意：

- 该中间件只对 `https://docs.qq.com/`、`https://group.docs.qq.com/`、`https://saas.docs.qq.com/`、`https://wenku.docs.qq.com/` 生效（`deps/18.js:3753`）。
- 因为域名重写在前，agentgateway 的相对 URL 会先变成 `https://docs.qq.com/...`，所以一定命中。
- `sseRequest` 的 body 先 `JSON.parse` 成对象再传给 dispatch（`78.js:438`），所以 SSE 请求同样会带 body `xsrf`。

## 5. 没有签名

- agentgateway 链路没有 md5/sha/hmac/ticket/signature。
- 唯一的签名在腾讯云 ASR：`HmacSHA1` + base64（`plugin_/wx3e17776051baf153/utils/speechRecognizerV2.js:168-178`）。

## 6. 登录失效与业务错误

请求层识别 retcode：

```
cgicode || cgiCode || retcode || retCode || ret || code || 0
```

命中 `11000/11004/11005/11006/100000/12100` → 重新登录（`deps/18.js:3762-3765`）。

聊天层识别 `RUN_ERROR.retcode`：`439902`–`439907`（`74.js:18505-18524`），`439960`–`439999` 静默（`74.js:18675-18690`）。

## 7. PC 复用判断

- 协议层面：请求里没有小程序专属字段（无 `wx.login` code、无 `encrypted_data`、无签名），鉴权完全靠 Cookie 与 TOK/xsrf。
- 因此 PC 端只要拿到同一套 `uid`/`uid_key`/`utype` 与 TOK/xsrf，就能构造等价请求。
- 风险点（未决）：
  1. 服务端是否校验 `Referer` 必须是 `servicewechat.com`；
  2. 服务端是否要求 `utype=wx` 时必须带 `wx_openid`；
  3. `utype=qq` 的 PC 会话是否被 agentgateway 接受；
  4. 是否还有网关层（如 WAF）按 UA 拦截。
