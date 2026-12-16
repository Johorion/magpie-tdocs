# 腾讯文档微信小程序逆向：登录态与账号体系

逆向对象：`<微信小程序缓存>/腾讯文档`
小程序 appId：`wxd45c635d754dbf59`（多处硬编码：`deps/18.js:2521`、`deps/18.js:8351` 的 `ALLOWED_APP_IDS`）。
证据等级：反编译实证（文件:行号）/ 抓包实证 / 配置实证 / 推断 / 未决。本包内无抓包文件，本轮无抓包实证。

---

## 0. 结论速览

| 问题 | 结论 | 证据等级 |
|---|---|---|
| 小程序登录链路 | `wx.login` 取 code → `POST /cgi-bin/api/wechat/miniprogram/login {code, appid}` → 返回 `uid`、`uid_key`、`docToken`、`wx_openid` | 反编译实证 `deps/18.js:2519`、`deps/18.js:10673` |
| 最终写入什么 | wx storage `_multi_login_info_json_str` = `{uid, uid_key, utype, wxUserInfo}`；**不依赖** `document.cookie` 或 `Set-Cookie` | 反编译实证 `deps/18.js:1602-1642` |
| 请求怎么带登录态 | 每个 docs.qq.com 请求把 `{uid, uid_key, utype, wx_appid, wx_openid, wx_unionid}` 合并进 `header.cookie` 对象，再序列化成 `k=v; k=v` | 反编译实证 `deps/18.js:9721-9745`、`deps/18.js:9653-9682` |
| docs.qq.com cookie 名称 | 小程序链路：`uid`、`uid_key`、`utype`（值 `wx`/`qq`）、`wx_appid`、`wx_openid`、`wx_unionid`；SaaS：`TDOCS_UID`、`TDOCS_UID_KEY`、`TDOCS_UTYPE` | 反编译实证 `deps/18.js:10649-10660`、`deps/18.js:10616-10618` |
| 是否有 CSRF token | 有。`docs.qq.com/cgi-bin/` 与 `/online_docs_cgi/` 请求：cookie `TOK=<8位hex>`，同时 query 与 body 带 `xsrf=<同值>` | 反编译实证 `deps/18.js:8394-8421` |
| PC 与小程序是否共用 cookie | 小程序用 `uid/uid_key` 直注；PC 网页优先用会话 cookie `DOC_SID`/`SID`（或 `uid`+`uid_key`）。两者可通过 `/session/jump` 互转 | 反编译实证 `deps/44.js:264`、`packages/miniapp-home/deps/51.js:4077-4112` |
| 账号信息接口 | `GET /cgi-bin/online_docs/user_info?get_vip_info=1` | 反编译实证 `deps/18.js:373` |
| 显示名/头像 | `nick` → `userName`；`avatar` → `userPic` | 反编译实证 `packages/miniapp-home/deps/53.js:1250-1251` |
| 稳定 ID | `uid`（登录返回的 `uid`，等价 `docToken.tinyId` 与 `user_info.tinyid`）；`uin` 是数字 QQ 号；`wx_openid` 只在微信态 | 反编译实证 `deps/18.js:10673`、`packages/miniapp-home/deps/53.js:1247-1249` |
| PC 端登录态来源 | **未在小程序包内**。包内只有「小程序 uid/uid_key → 网页会话」的桥（`/session/jump`）。PC 扫码/账号密码登录需按 docs.qq.com 网页端补齐 | 反编译实证 + 未决 |

---

## 1. 小程序登录链路

### 1.1 总览

```
wx.login()
  → code
  → POST https://docs.qq.com/cgi-bin/api/wechat/miniprogram/login
      body: code=<code>&appid=wxd45c635d754dbf59   (form-urlencoded)
  → 响应 data: uid, uid_key, docToken{tinyId,sig}, wx_appid, wx_openid, wx_unionid
  → LoginInfo(uid, uidKey, wxUserInfo)
  → storage["_multi_login_info_json_str"] = {uid, uid_key, utype, wxUserInfo}
  → 之后每个 docs.qq.com 请求: header.cookie = {uid, uid_key, utype, wx_*}
```

### 1.2 逐跳明细

#### 跳 1：wx.login 取 code

- 调用点：`deps/18.js:1443`（老授权登录）、`deps/18.js:1296`（自定义头像昵称）、`deps/18.js:1570`（新授权）。
- 包装：`deps/18.js:8858-8871` 的 `getLoginCode()` 读 `res.code`，没有 code 就抛「获取登录凭证失败」。
- 底层：`deps/2.js:166` 把 `wx.login` 做了 promise 化（`login: Object(a.a)(wx.login)`）。
- 结果：`{code, errMsg}`。code 有效期由微信控制，不在此包。

#### 跳 2：交换登录票据

- 函数：`deps/18.js:2513-2528`（导出名 `c`）。
- URL：`/cgi-bin/api/wechat/miniprogram/login`，域名经请求中间件改写为 `https://docs.qq.com`（`deps/18.js:3753`）。
- 方法：POST。
- Body：

| 字段 | 值 | 证据 |
|---|---|---|
| `code` | `wx.login` 返回的 code | `deps/18.js:2520` |
| `appid` | `wxd45c635d754dbf59` | `deps/18.js:2521` |

- Content-Type：`application/x-www-form-urlencoded`。中间件对 `https://docs.qq.com/cgi-bin/` 前缀且带 body 且未指定 content-type 的请求强制设置（`deps/18.js:3745-3751`）。
- 响应：客户端只读以下键，全量键未知。

| 响应键 | 用途 | 证据 |
|---|---|---|
| `data.uid` | 账号 uid（优先） | `deps/18.js:10673` |
| `data.uid_key` | 账号 uid_key（优先） | `deps/18.js:10673` |
| `data.docToken.tinyId` | `uid` 的备用来源 | `deps/18.js:10673` |
| `data.docToken.sig` | `uid_key` 的备用来源 | `deps/18.js:10673` |
| `data.wx_appid` | 写入 wxUserInfo | `deps/18.js:10674` |
| `data.wx_openid` | 写入 wxUserInfo | `deps/18.js:10675` |
| `data.wx_unionid` | 写入 wxUserInfo | `deps/18.js:10676` |

#### 跳 3：构造 LoginInfo

- 类：`deps/18.js:10644-10684`（模块 78 导出 `c`）。
- 构造参数：`(uid, uidKey, wxUserInfo)`，`baseUrl = "docs.qq.com"`。
- `createLoginInfo(response)` 逻辑（`deps/18.js:10661-10677`）：
  - `uid = response.data.uid ?? response.data.docToken.tinyId`
  - `uid_key = response.data.uid_key ?? response.data.docToken.sig`
  - 微信/企业微信环境：`wxUserInfo = {wx_appid, wx_openid, wx_unionid}`；其它环境为 `undefined`
- `utype` getter（`deps/18.js:10679-10682`）：微信或企业微信且非 QQ 环境 → `"wx"`，否则 `"qq"`。
- 也支持从 cookie 字符串创建：`"uid=..; uid_key=.."`（`deps/18.js:10664-10671`）。这条用于网页端 oneid 回传（见 1.6）。

#### 跳 4：持久化

- 存储键：`_multi_login_info_json_str`（`deps/18.js:1642`）。
- 写入内容（`deps/18.js:1622-1634`）：

| 键 | 含义 |
|---|---|
| `uid` | 账号 uid |
| `uid_key` | 账号 uid_key |
| `utype` | `wx` 或 `qq` |
| `wxUserInfo` | `{wx_appid, wx_openid, wx_unionid}` |

- 读取时会校验 `uid` 与 `uid_key` 都存在，并把 `{uid, uid_key, utype}` 写入预取 token（`deps/18.js:1602-1621`）。
- SaaS 账号另用一个键：`_multi_login_info_json_str_saas`，内容 `{tdocsUid, tdocsUidKey, tdocsUtype}`（`deps/18.js:9756-9788`）。
- 登录优先级：`[SAAS, WX]`（`deps/18.js:1757`，常量 `W.LOGIN_PRIORITY`）。

#### 跳 5：每个请求注入 cookie

- 注入中间件：`deps/18.js:9721-9745`（模块 590）。条件：请求 hostname 属于 `["docs.qq.com", "group.docs.qq.com", "saas.docs.qq.com"]`（白名单在 `deps/18.js:3753`）。
- 合并内容：`loginInfo.getAPICookieEntries()`（`deps/18.js:10649-10654`）：

```
{ uid, uid_key, utype, ...wxUserInfo }
```

- 序列化中间件：`deps/18.js:9653-9682`（模块 588）。
  - 对象 → `"k=v; k=v"`。
  - 若 storage 有 `txdoc_pwd_token`，追加为 cookie（`deps/18.js:9666`）。
  - 解析响应 `Set-Cookie` 到 `header.setCookie`，但**不写回 storage**，不用于后续鉴权。
- 结论：小程序鉴权靠「每请求重放 uid/uid_key」，不是浏览器 cookie 罐。

### 1.3 QQ 小程序分支

- 函数：`deps/18.js:2489-2512`（导出名 `b`）。
- URL：`POST /v2/user/login`。
- Body：

```
{
  login_method: "QQMP",
  mp_token: {
    code: <code>,
    appid: "1108338344",
    encrypted_data: <encryptedData>,
    iv: <iv>
  }
}
```

- 登录前后端判断用 `isQQOrTim` / `isQQEnv`（`deps/18.js:1466-1472`）。
- 该分支只对 QQ 小程序有效，PC 插件不可复用。

### 1.4 登录态校验与登出

| 动作 | 请求 | 响应/处理 | 证据 |
|---|---|---|---|
| 校验 | `POST //<base>/v2/util/auth/check` | 读 `data.valid`（boolean）；5 秒超时；异常时按 `valid=true` 放行并上报 `auth_check_fallback` | `deps/18.js:2572-2585` |
| 登出 | `GET /session/logout` | 清服务端会话 | `deps/18.js:2644` |
| 登出后本地 | 清登录实例、清 oneid、清缓存登录态；整库清 storage 在全局登出函数里 | `deps/18.js:1707-1709`、`deps/18.js:1848` | 反编译实证 |

- 登录态错误码会触发重新登录：`[11000, 11004, 11005, 11006, 100000, 12100]`（`deps/18.js:3812`，中间件错误处理器）。

### 1.5 扫码登录（PC 二维码）

这条链路解决「PC 生成二维码，小程序扫码确认」。包内只有小程序侧：

| 步骤 | 请求 | Body | 证据 |
|---|---|---|---|
| 扫码确认 | `POST /cgi-bin/api/polling/key/login` | `{key, appid: (QQ?"1108338344":"wxd45c635d754dbf59"), code}`；header `cookie: {utype}` | `deps/18.js:2595-2606` |
| 扫码绑定 | `POST /cgi-bin/api/wechat/bind` | `{key}` | `deps/18.js:2617-2622` |

- `key` 来自二维码。二维码生成、PC 轮询结果、会话落地都不在本包 → 未决（需按 docs.qq.com 网页端补齐）。
- 扫码页 `packages/miniapp-wechat-scenario/scan-to-login/scan-to-login.js` 是空 `Page({data:{}})`，真正的确认 UI 不在包内（`pages/landingpage/landingpage.js:8-17` 只做 redirect）。

### 1.6 SaaS / OneID 分支

- SaaS 账号类：`deps/18.js:10598-10688`。
  - `baseUrl = "saas.docs.qq.com"`。
  - cookie：`TDOCS_UID`、`TDOCS_UID_KEY`、`TDOCS_UTYPE`（`deps/18.js:10616-10618`）。
  - WebView query：`tdocs_uid`、`tdocs_uid_key`、`tdocs_utype`（`deps/18.js:10622-10624`）。
  - `isTemporary`：`utype !== "eid"`（`deps/18.js:10636-10638`）。
- OneID（手机号登录页）：
  - 页面：`https://docs.qq.com/scenario/oneid-phone-number-login.html`（`packages/miniapp-account/oneid-login/oneid-login.js:28`）。
  - 网页回传消息 → `createLoginInfo(cookie, SAAS)`（`deps/18.js:3899-3909`）。
  - 临时凭证存储：`oneid_login_info_key`（`deps/18.js:3888-3897`）。
- OneID 回传处理（`deps/18.js:3907`）：`baseUrl` 为 `docs.qq.com` 时按 WX 登录并登出 SaaS（`a.e.handleLogout(SAAS)`）；否则按 SaaS 保存 oneid 登录态（`l.setOneIdLoginInfo(i)`）。

### 1.7 登录相关状态位

| 键/枚举 | 含义 | 证据 |
|---|---|---|
| `explicit_logout_flag` | 用户主动登出标记 | `deps/18.js:9355-9357` |
| `have_logged_in_flag` | 是否完成首次登录（OOBE） | `deps/18.js:9374` |
| AuthReason 枚举 | 0 无需授权、1 无资料、2 资料非法、3 默认资料、4 主动登出、5 OOBE、6 隐私协议失效、7 未授权用户信息 | `deps/18.js:2383-2385` |
| 登录结果枚举 | 0 游客、1 新授权用户、2 已有授权用户 | `deps/18.js:2380-2382` |
| 预取签名登录态 | `onData` 收到 `loginSig{update_type, uid, uid_key}` 时直接重建 LoginInfo | `app.js:236-244` |

---

## 2. docs.qq.com 的登录态

### 2.1 小程序链路的 cookie 名

`deps/18.js:10649-10660`（`getAPICookieEntries` 与 `getWebViewCookieQueryUnencoded` 返回同一组键）：

| 键 | 值 | 说明 |
|---|---|---|
| `uid` | 账号 uid | 必有 |
| `uid_key` | 账号 uid_key | 必有 |
| `utype` | `wx` 或 `qq` | 必有 |
| `wx_appid` | 小程序 appId | 仅微信/企业微信环境 |
| `wx_openid` | 微信 openid | 仅微信/企业微信环境 |
| `wx_unionid` | 微信 unionid | 仅微信/企业微信环境 |

SaaS：`TDOCS_UID`、`TDOCS_UID_KEY`、`TDOCS_UTYPE`（`deps/18.js:10616-10618`）。

### 2.2 CSRF token

- 中间件：`deps/18.js:8394-8421`（模块 471）。
- 客户端挂载范围：URL 以 `https://docs.qq.com/cgi-bin/` 或 `https://docs.qq.com/online_docs_cgi/` 开头（调用点 `deps/18.js:3753-3755`）。
- 服务端实际校验范围：**`/api/v6/agentgateway/*` 同样校验 TOK/xsrf**。实测（`live.md` §5）：TOK 与 xsrf 不一致时全部 agentgateway 接口返回 HTTP 200 + `{"retcode":11007,"msg":"非法请求"}`。本条修正 2026-12-13 前「只对 cgi-bin 生效」的写法。
- 生成：小程序里是 `Math.random().toString(16).slice(2, 10)`，8 位十六进制（`deps/18.js:8402-8404`）；**PC 网页端的 TOK 是服务端在页面响应里下发的 16 位 hex cookie**（实测 `Set-Cookie: TOK=<16位hex>`），前端直接读 cookie 当 xsrf。插件必须优先使用 cookie 里已有的 TOK。
- 三处携带：
  1. cookie `TOK=<值>`；
  2. query `xsrf=<值>`；
  3. body `xsrf=<值>`（有 body 时）。
- 对应错误码：`XSRF_ERROR = 11007`（`deps/18.js:9171`）。

### 2.3 其它 cookie / 请求头

| 名称 | 用途 | 证据 |
|---|---|---|
| `txdoc_pwd_token` | 文档独立密码 token，从 storage 读，追加到 cookie | `deps/18.js:9666` |
| `routeProxyCookie` | 测试环境路由 cookie，存 storage 并带 4 小时过期 | `deps/18.js:3833-3837`、`deps/18.js:3863` |
| `x-trace-id` | 请求链路 id（日志用） | `deps/18.js:9707` |

### 2.4 网页端 cookie 名称（包内共享 docs-login 库）

包内打包了 `@tencent/docs-login` 的网页版逻辑（`packages/miniapp-home/deps/51.js:3926-4112`）。它读取的 cookie 名：

| 常量 | 值 | 证据 |
|---|---|---|
| 会话 | `DOC_SID` | `packages/miniapp-home/deps/51.js:4077` |
| 会话（备用） | `SID` | `packages/miniapp-home/deps/51.js:4078` |
| uid | `uid` | `packages/miniapp-home/deps/51.js:4079` |
| SaaS uid | `TDOCS_UID` | `packages/miniapp-home/deps/51.js:4080` |
| SaaS uid（旧） | `tdoc_uid` | `packages/miniapp-home/deps/51.js:4081` |
| utype | `utype` | `packages/miniapp-home/deps/51.js:4082` |
| 企业微信 | `wedrive_uin` | `packages/miniapp-home/deps/51.js:4083` |
| uid_key | `uid_key` | `packages/miniapp-home/deps/51.js:4084` |
| SaaS uid_key | `TDOCS_UID_KEY` | `packages/miniapp-home/deps/51.js:4085` |

登录判定（`packages/miniapp-home/deps/51.js:4090-4112`）：

- 有 `window.basicClientVars.userInfo.tinyId` → 已登录。
- SaaS/私有化：`TDOCS_UID` + `TDOCS_UID_KEY`。
- ToC：`DOC_SID` 或 `SID`，或 `uid` + `uid_key`。

网页端用户对象字段（`packages/miniapp-home/deps/51.js:3979-4050`）：`tinyId, corpId, corpName, englishName, loginType, uin, uidSource, openId, userPic, userName, nowUserIndex`。`uidSource` 枚举见 `packages/miniapp-home/deps/51.js:3926-3948`（2 = 微信，1 = QQ，4 = 邮箱，8 = 手机等）。

### 2.5 PC 与小程序是否共用同一套 cookie

- 小程序：没有 cookie 罐。每个请求临时拼 `uid/uid_key/utype`（§1.2 跳 5）。
- PC 网页：优先 `DOC_SID`/`SID` 会话 cookie，其次 `uid`+`uid_key`（`packages/miniapp-home/deps/51.js:4090-4112`）。会话 cookie 由 docs.qq.com 网页登录下发。
- 两者可以互转：
  - 小程序 → 网页：`https://docs.qq.com/session/jump`，query 带 `target`、`uid`、`uid_key`、`utype`、`wx_appid`、`wx_openid`、`wx_unionid`、`dark_mode_setting`，可选 `clear=1`（`deps/44.js:251-266`）。
  - 开关 301 打开且租户为微信时，不走 `session/jump`，直接把同样的 query 拼到文档 URL（`deps/44.js:203`、`deps/44.js:259`）。
  - 小程序 WebView 还会把 `wx.login` code 当 `utm_campaign=<code>&utm_medium=<expireTs>` 传给网页，5 分钟过期（`deps/44.js:209-227`）。
- 结论：**PC 端登录态来源未在小程序包内，需按 docs.qq.com 网页端补齐**。包内只有「小程序态 → 网页态」的桥和网页态的读取库。

---

## 3. 账号信息接口

### 3.1 `GET /cgi-bin/online_docs/user_info?get_vip_info=1`

- 调用点：`deps/18.js:365-375`（模块 110 导出 `c`）。
- 域名：`getRequestBaseDomain()` = `docs.qq.com`（WX）或 `saas.docs.qq.com`（SaaS）（`deps/18.js:8084`）。
- 响应字段（全部来自读取点 `packages/miniapp-home/deps/53.js:1216-1256`）：

| 字段 | 类型 | 语义 | 读取点 |
|---|---|---|---|
| `retcode` | number | 0 = 成功，非 0 抛错 | `packages/miniapp-home/deps/53.js:1223` |
| `uin` | number/string | QQ uin（数字） | `packages/miniapp-home/deps/53.js:1247` |
| `tinyid` | string | 文档账号 uid | `packages/miniapp-home/deps/53.js:1248` |
| `wx_openid` | string | 微信 openid | `packages/miniapp-home/deps/53.js:1249` |
| `nick` | string | 昵称 | `packages/miniapp-home/deps/53.js:1250` |
| `avatar` | string | 头像 URL | `packages/miniapp-home/deps/53.js:1251` |
| `vip` | string(JSON) 或 object | 会员信息。字符串时 `JSON.parse` | `packages/miniapp-home/deps/53.js:1226-1240` |

`vip` 内部字段（`packages/miniapp-home/deps/53.js:1227-1236`）：

| 字段 | 语义 |
|---|---|
| `vip_level` | 套餐等级（枚举见 quota.md §3.1） |
| `avatar_frame_url` / `avatar_pendant_url` | 头像框 |
| `renewal_status` | 是否自动续费 |
| `expired_status` | 是否过期 |
| `corp_vip_level` | 企业会员等级 |
| `cursor_id` / `cursor` | 会员光标 |
| `badge_url` | 铭牌 |

补充：同一响应还会被 `camelizeKeys` 展开（`deps/shared-vendor.js:8080-8110` 模块 543），再与原始字段合并（`packages/miniapp-home/deps/53.js:1245-1254`）。所以同一语义可能有 snake/camel 两种键。

说明：以上是客户端读取的键。`user_info` 实测返回 44 个键并含 `uid`（`live.md` §4、`captures/live-user-info.json`），A5 已关闭。

`vip_level` 的取值优先级（实测）：`vip.vip_level` 为 1，`vip_info.vip_level` 为 0，`/api/vipcenter/info/all` 的 `result.all.info.vip_level` 为 1。以 **`vip.vip_level` 与 `vipcenter` 为准，`vip_info.vip_level` 不用**。

### 3.2 账号显示名与头像

- 显示名：`user_info.nick` → `userName`（`packages/miniapp-home/deps/53.js:1250`）。UI 读取：`packages/miniapp-home/home-v2/home-v2.js:1304`（顶栏）、`:3279`（个人资料面板）。
- 头像：`user_info.avatar` → `userPic`（`packages/miniapp-home/deps/53.js:1251`）。UI：`packages/miniapp-home/home-v2/home-v2.js:1288`、`:3264`。
- 头像框：`vip.avatarFrameUrl`（`packages/miniapp-home/home-v2/home-v2.js:1244`）。
- 资料面板还会显示 `uin`（前缀 "QQ: "，`packages/miniapp-home/home-v2/home-v2.js:3252`）。

### 3.3 稳定 ID

| 候选 | 是否稳定账号 id | 证据 |
|---|---|---|
| `uid` | 是。登录返回 `data.uid`，缺省用 `docToken.tinyId`；`user_info.tinyid` 同源 | `deps/18.js:10673`、`packages/miniapp-home/deps/53.js:1248`、`packages/miniapp-home/deps/53.js:1169` |
| `uid_key` | 不是 id，是密钥/签名 | `deps/18.js:10673` |
| `uin` | 数字 QQ 号，仅 QQ 账号有；代码只展示，不做索引 | `packages/miniapp-home/deps/53.js:1247`、`packages/miniapp-home/home-v2/home-v2.js:3252` |
| `wx_openid` | 微信身份，非文档全局 id；用于上报与绑定 | `packages/miniapp-home/deps/53.js:1249`、`deps/18.js:1781` |
| `wx_unionid` | 微信开放平台 id；登录后存 cookie，未做账号键 | `deps/18.js:10676` |
| `openid`（登录返回） | 与 `wx_openid` 同值 | `packages/miniapp-home/deps/53.js:1249` |

结论：插件用 `uid` 作为账号主键；`uin`、`wx_openid`、`wx_unionid` 作为属性保存。

### 3.4 其它账号接口

| 接口 | 方法 | 用途 | 字段 | 证据 |
|---|---|---|---|---|
| `/cgi-bin/online_docs/user_info/check` | POST | 是否关注公众号 | `data.subscribe` | `deps/18.js:380-388` |
| `/cgi-bin/online_docs/bind/permission/uid` | GET | 绑定信息 | `qq_nick`、`qq_avatar`、`wx_nick`、`wx_avatar`、`allow_unbind`、`next_allow_unbind_time` | `deps/18.js:423-431`；读取点 `packages/miniapp-account/user-unbind/user-unbind.js:47-70`、`:86-95` |
| `/cgi-bin/online_docs/user_unbind` | POST | 解绑 | `{type}`；微信态传 1，QQ 态传 2 | `deps/18.js:414-416`；调用点 `packages/miniapp-account/user-unbind/user-unbind.js:121` |
| `/api/userinfo/set` | POST | 改昵称/头像 | `{nick, avatar, version}` | `deps/18.js:2559-2563` |
| `/v2/user/attribute/get` | GET | 用户属性 | `header.code`、`userAttribute`（JSON 字符串，`attributes:[{name,value}]`） | `packages/miniapp-privileges/share-panel/share-panel.js:7047-7068` |
| `/v2/user/attribute/update` | POST | 写用户属性 | `{userAttribute: JSON.stringify({attributes:[...]})}` | `packages/miniapp-privileges/share-panel/share-panel.js:7098-7112`；`packages/miniapp-home/deps/49.js:698-705` |
| `/api/v6/team/userteam/count` | GET | 团队数/红点 | `result.teamCount`、`redNotifyCount`、`hasNotify` | `packages/miniapp-home/deps/85.js:113-131` |
| `/api/v6/team/userteam/info` | POST | 团队详情 | `data.result` | `packages/miniapp-home/deps/85.js:143-149` |
| `/api/v6/team/share/token/parse` | POST | 解析团队分享 token | `{token}`，读 `data.result` | `packages/miniapp-home/deps/85.js:138-142` |
| `/api/v6/account-mgr/buddyone/status` | POST | Buddy One 绑定状态 | `retcode`、`result.bound` | `packages/miniapp-home/home-v2/home-v2.js:54`、`:148-167` |
| `/api/v6/account/buddyone/upgrade-par` | POST | 绑定前置 | `{scene:"normal"}` → `result.stateToken` | `packages/miniapp-account/buddyone/bind.js:42-50` |
| `/api/personalize/owner/viplevel` | POST | 文档所有者等级 | `{file_id[, get_all]}` → `data.retcode`、`data.result.vip_level`、`vip_info.badge_url` | `deps/18.js:393-405`、`:5498-5513`、`:8293-8305` |

账号管理网页：

- 个人账号面板：`https://docs.qq.com/scenario/account-managing-panel.html`；SaaS 用 `saas-profile.html`（`packages/miniapp-account/user-bind-info/user-bind-info.js:26-30`）。
- 手机号/OneID 登录：`https://docs.qq.com/scenario/oneid-phone-number-login.html`（`packages/miniapp-account/oneid-login/oneid-login.js:28`）。
- 登录错误兜底会跳 `https://docs.qq.com/login.html`（`deps/44.js:558`）。

---

## 4. 小程序与 PC 的差异

### 4.1 差异表

| 维度 | 微信小程序 | PC 网页 |
|---|---|---|
| 登录方式 | `wx.login` code 换 `uid/uid_key` | 微信扫码 / QQ 扫码 / 账号密码（`docs.qq.com/login.html`） |
| 票据载体 | 每请求拼 `uid/uid_key/utype` cookie | `DOC_SID`/`SID` 会话 cookie，或 `uid`+`uid_key` |
| CSRF | `TOK` cookie + `xsrf` | 同一套（网页端同样有 cgi-bin 中间件，见 `deps/18.js:3753`） |
| 登录态校验 | `/v2/util/auth/check` | 同左（接口通用） |
| 扫码登录 | 小程序是「被扫方」，提交 `key` + code | PC 是「生成二维码 + 轮询」方，代码不在包内 |
| 账号信息 | `/cgi-bin/online_docs/user_info` | 同左 |
| 额度/套餐 | `/api/vipcenter/info/all`、`/v2/vipcenter/aitoken/*` | 同左 |

### 4.2 插件（PC）可复用的接口

可直接复用（只需 `uid` + `uid_key` + `utype` cookie，或 PC 会话 cookie）：

1. `/cgi-bin/online_docs/user_info?get_vip_info=1`（账号 + 会员）
2. `/api/vipcenter/info/all`（套餐）
3. `/v2/vipcenter/aitoken/get-v2`、`/points/list`、`/points/buddy-one/list`、`/aitoken/list`、`/ack`（AI 积分）
4. `/api/v6/promotion/ai-task/list`（任务积分）
5. `/v2/vipcenter/rights/get`、`/rights/consume`、`/right/get`（功能权益）
6. `/v2/file/suite/space`（存储）
7. `/api/v6/agentgateway/*`（AI 对话与会话）
8. `/api/v6/account-mgr/buddyone/status`（Buddy One）
9. `/v2/util/auth/check`（校验）
10. `/session/jump`（若已有 uid/uid_key，用它换网页会话）

不可复用：

1. `/cgi-bin/api/wechat/miniprogram/login`：要小程序 appId + `wx.login` code。
2. `/v2/user/login`（QQMP）：要 QQ 小程序环境。
3. `wx.login`、小程序 storage、`_multi_login_info_json_str`。
4. PC 扫码二维码生成与轮询：包内只有小程序确认侧（`/cgi-bin/api/polling/key/login`）。

---

## 5. 未决项

| 编号 | 未决问题 | 需要的证据 |
|---|---|---|
| A1 | `/cgi-bin/api/wechat/miniprogram/login` 的完整响应键与 `Set-Cookie` | 真机抓包 |
| A2 | PC 扫码登录的二维码生成接口与轮询接口 | docs.qq.com 网页端逆向/抓包 |
| A3 | `DOC_SID` 的写入时机与有效期 | PC 网页抓包 |
| A4 | `data.uid` 与 `data.docToken.tinyId` 是否总相等 | 抓包对比 |
| A5 | ~~`user_info` 完整键集（是否含 `uid`、`qq_nick`、`wx_nick`）~~ | 已实测关闭：44 键，含 `uid`（`live.md` §4） |
| A6 | `utype` 除 `wx`/`qq`/`eid` 外的取值 | 网页端抓包 |
| A7 | 扫码登录后 PC 会话是否直接来自 `/cgi-bin/api/polling/key/login` | 端到端抓包 |
