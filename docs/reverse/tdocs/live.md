# 腾讯文档 AI 链路实测（PC 受控 Chrome + docs.qq.com Cookie）

实测日期：2026-12-13。日志时间为 UTC，括号内为北京时间。

> 2026-12-16 复核：4399xx 已按客户端码表补齐映射，模型/限额/能力更新见 `live-20261216.md`；本文保留 2026-12-13 原始记录。

实测对象：`https://docs.qq.com` 的 Cookie 通道，目标是验证 `protocol.md` §10 的最小可行请求能否从 PC 发出。

证据等级沿用逆向文档的约定，本文件的实测结论一律标 **抓包实证**（本文件即原始记录来源），未能执行的标 **未实测**。

---

## 0. 结论速览

| # | 结论 | 证据等级 |
|---|---|---|
| 1 | 登录入口只有 `https://docs.qq.com/desktop`：HTTP 200、0 次跳转、未登录时页面自带微信扫码 iframe | 抓包实证 |
| 2 | `https://docs.qq.com/login.html` 返回 302 到 `http://docs.qq.com/scenario/login-mobile.html`（移动端登录页，浏览器实测再跳到 `ti.qq.com/open_qq` 手机 QQ 拉起页），不能作为 PC 扫码入口 | 抓包实证 |
| 3 | `https://docs.qq.com/` 返回 200、0 次跳转，是首页而不是登录入口 | 抓包实证 |
| 4 | 微信扫码登录成功。登录态判定 `DOC_SID`/`SID` 或 `uid`+`uid_key` 均成立；扫码到探测通过耗时 44 秒 | 抓包实证 |
| 5 | `GET /cgi-bin/online_docs/user_info?get_vip_info=1` 在 PC Cookie 下可用，`retcode=0`，返回真实 `nick`/`avatar`/`tinyid`/`uin`/`uid_source=2`（微信） | 抓包实证 |
| 6 | `POST /api/vipcenter/info/all` 可用，`retcode=0`，`result.all.info.vip_level=1`（免费），`vip`/`super_vip`/`super_vip_plus`/`buddy_one` 的 `status` 全为 1（ClOSE） | 抓包实证 |
| 7 | `POST /v2/vipcenter/aitoken/get-v2` 可用，`retcode=0`，返回 31 个键；该账号 `documentTask` 余额 60.00 积分，`documentIdentity` 与 `documentPurchased` 均为 0.00 | 抓包实证 |
| 8 | 全部 `/api/v6/agentgateway/*` 返回 HTTP 200 + `{"retcode":11007,"msg":"非法请求"}`（网关层 XSRF 错误），不是 SSE | 抓包实证 |
| 9 | 11007 的根因是请求同时带了两个 `TOK` cookie：浏览器已有的服务端 TOK（16 位 hex）在前，随机 TOK 在后，`xsrf` 用了随机值，服务端取到前者导致不匹配 | 抓包实证（请求头）+ 反编译实证（网页端 bundle） |
| 10 | 网页端 `TOK` 的来源已定位：`docs.qq.com` 在页面响应里下发 `TOK=<16 位 hex>`；前端 `KC()` 直接读 `TOK` cookie 当 `xsrf` | 抓包实证 + 反编译实证 |
| 11 | `POST /api/v6/agentgateway/chat` 成功路径、SSE 帧、上下文复用、cancel、history、runtimes：**未实测** | 未实测 |
| 12 | 积分消耗 0：失败请求不扣分，实测前后 `documentRemainingDisplay` 都是 `60.00` | 抓包实证 |

---

## 1. 环境与版本

| 项 | 值 |
|---|---|
| 浏览器 | 本机 Chrome 158.0.0.0（`C:\Program Files\Google\Chrome\Application\chrome.exe`） |
| 启动参数 | `--remote-debugging-port=0`、`--user-data-dir=<mkdtemp>`、`--remote-allow-origins=*`、`--exclude-switches=enable-automation`、`--no-first-run`、`--no-default-browser-check`、`--disable-features=Translate`、`--disable-background-networking`、`--disable-sync`、`--disable-extensions`、`--new-window` |
| profile | `mkdtemp` 一次性目录；每轮结束/超时都删除，实测结束后 `NO_PROFILE_LEFT` |
| 反自动化注入 | `Page.addScriptToEvaluateOnNewDocument` 注入 `navigator.webdriver=false` + `window.chrome` 补齐 + `navigator.languages`；未使用 `--disable-blink-features=AutomationControlled` |
| 端口确认 | 读 `DevToolsActivePort`，不看进程退出码 |
| 请求工具 | Node v24.22.3 原生 `fetch`，SSE 用 `response.body.getReader()` 逐块解码 |
| UA（实测抓取） | `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36` |
| 实测脚本 | 临时目录 `%TEMP%\tdocs-live-20261213\run.mjs`，未放进仓库 |

---

## 2. 登录页实测

### 2.1 唯一入口：`https://docs.qq.com/desktop`

```
GET https://docs.qq.com/desktop
HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Content-Length: 117778
Set-Cookie: tgw_l7_route=...; Path=/; sameSite=None; Secure
Set-Cookie: traceid=...; domain=.docs.qq.com; path=/; secure
```

- 0 次跳转，`document.title` = `腾讯文档`。
- 未登录时页面内直接渲染微信扫码 iframe：

```
<iframe class="authkit-auth-provide-iframe" id="account-auth-provider-iframe"
  src="https://open.weixin.qq.com/connect/qrconnect?appid=wx02b8ff0031cec148
       &redirect_uri=https%3A%2F%2Fdocs.qq.com%2Fscenario%2Fbind-wx-quick-login.html%3Ffrom%3Dauth-kit-provider
       &response_type=code&scope=snsapi_login&self_redirect=true&stylelite=0
       &state=docs.qq.com&lang=cn&color_scheme=dark&href=...#wechat_redirect"
  width=432 height=340>
```

- 扫码回调落地页：`https://docs.qq.com/scenario/bind-wx-quick-login.html?from=auth-kit-provider`。
- 页面同时提供 `QQ登录`、`其他账号登录`（手机号 / 企业微信 / SSO）三个 tab，微信 tab 默认选中。

### 2.2 被否决的入口

| URL | 实测 | 否决原因 |
|---|---|---|
| `https://docs.qq.com/login.html` | `HTTP/1.1 302 Moved Temporarily`，`Location: http://docs.qq.com/scenario/login-mobile.html`；跳转链为 `login.html → scenario/login-mobile.html → ti.qq.com/open_qq/index.html?url=https%3A%2F%2Fdocs.qq.com%2Fdesktop`（标题「手机QQ」） | 移动端登录页，PC 上会去拉手机 QQ，不是 PC 扫码入口 |
| `https://docs.qq.com/` | `code=200`、`redirects=0` | 首页，没有任何登录控件或扫码 iframe，不是登录入口 |

`login.html` 的 302 响应同时下发：

```
Set-Cookie: TOK=<16 位 hex>; domain=.docs.qq.com; path=/; secure
Set-Cookie: hashkey=<TOK 前 8 位>; domain=.docs.qq.com; path=/; secure
```

这条是后面 11007 根因的关键证据：**TOK 是服务端在页面响应里下发的，不是客户端随机生成**（网页端）。

---

## 3. 登录态（cookie 名，值全部脱敏）

第一轮扫码登录后，`Storage.getCookies` 拿到的 `*.qq.com` cookie 名（30 个）：

```
TOK, hashkey, traceid, a_pk__02, a_sk__07__0WEB071JJOW4VSP7, fingerprint,
a_sk__03, a_sk__05, a_pk__04, qimei, a_sk__10, pgv_info, ts_last, ts_refer,
pgv_pvid, ts_uid, CheckKey, dark_mode_setting, low_login_enable,
uid, uid_key, utype, wx_appid, openid, access_token, refresh_token,
env_id, gray_user, DOC_SID, SID, tgw_l7_route
```

| 判定条件（按任务要求） | 实测结果 |
|---|---|
| `DOC_SID` 或 `SID` | 两者都有 |
| `uid` 且 `uid_key` | 两者都有 |
| 登录态探测 | `GET /cgi-bin/online_docs/user_info?get_vip_info=1` → HTTP 200、`retcode=0`、`nick` 非空 |

补充观察：

- `utype` 实测存在（网页扫码登录也会写），值脱敏。
- `TOK` 在**未登录**时就已下发（见 §2.2），登录后仍是同一机制。
- 风险 cookie（`a_pk__*`、`a_sk__*`、`qimei`、`fingerprint`）在**未登录**状态就已写入，不是登录后才出现。
- 扫码到探测通过耗时 44 秒（08:47:50Z 打开 /desktop → 08:48:34Z 探测通过）。

---

## 4. 接口逐个实测

所有请求统一带：`Origin: https://docs.qq.com`、`Referer: https://docs.qq.com/`、Chrome UA、`xsrf` 查询参数（与 `TOK` cookie、body `xsrf` 同值）。

### 4.1 `GET /cgi-bin/online_docs/user_info?get_vip_info=1`

HTTP 200，`retcode=0`，`msg=success`。响应键（44 个，全部来自实测）：

```
uid, domain_id, tinyid, toid, login, req_uid, qq_avatar, wx_avatar, uin, domain,
avatar, nick, wx_openid, email, phone, uid_source, wx_nick, client_ip, qq_nick,
work_id, corp_id, edit_doc_time, create_doc_time, login_time, app_flag,
credit_level, credit_msg, credit_time, third_appid, third_uid, expired,
third_source, wy_bind_uid, corp_name, is_grayed, english_name, login_type,
upgrade_status, wechat_official_account, is_default, vip_info, vip,
cgicode, retcode, ret, msg, create_time
```

| 字段 | 实测值（脱敏） | 结论 |
|---|---|---|
| `login` | `true` | 登录有效 |
| `nick` | `文档******vb` | 显示名可用 |
| `avatar` | `https://docsavatar.gtimg.com/***` | 头像可用（CDN 域名 `docsavatar.gtimg.com`） |
| `wx_avatar` | `https://thirdwx.qlogo.cn/***` | 微信头像字段单独存在 |
| `tinyid` / `uid` | `14******48`（两值相同） | 稳定账号 id 可用 |
| `uin` | 数字，已打码 | QQ 号字段存在（微信账号也有该键） |
| `uid_source` | `2` | 微信来源 |
| `login_type` | `2` | 与 `uid_source` 同口径 |
| `email` / `phone` / `qq_nick` / `corp_name` | 空 | 微信账号未绑定 |
| `vip` | JSON 字符串：`{"vip_level":1,"renewal_status":0,"expired_status":0,"corp_vip_level":0,"buddy_one_status":0,...}` | `vip_level=1`（NONE，免费） |
| `vip_info.vip_level` | `0` | 与上面的 `vip.vip_level=1` **不一致**，见 §8 |

### 4.2 `POST /api/vipcenter/info/all`

HTTP 200，`retcode=0`，`msg=成功`。

`result.all` 的键：`info`、`vip`、`super_vip`、`decoration_config`、`super_vip_plus`、`buddy_one`。

| 字段 | 实测值 | 结论 |
|---|---|---|
| `result.all.info.vip_level` | `1` | 套餐等级 NONE（免费），与 `user_info.vip.vip_level` 一致 |
| `result.all.info.expired_status` | `0` | 未过期 |
| `result.all.info.renewal_status` | `0` | 无自动续费 |
| `result.all.info.buddy_one_status` | `0` | 未绑定 Buddy One |
| `result.all.vip.status` | `1` | ClOSE（未开通） |
| `result.all.super_vip.status` | `1` | ClOSE |
| `result.all.super_vip_plus.status` | `1` | ClOSE |
| `result.all.buddy_one.status` | `1` | ClOSE |

四个订阅对象结构一致：`status`、`end_time`、`begin_time`、`renewal_status`、`renewal_period`、`vendor_type`、`latest_renewal_time`、`expired_status`、`create_time`、`update_time`、`buddy_one_operation_id`。

### 4.3 `POST /v2/vipcenter/aitoken/get-v2`

HTTP 200，`retcode=0`。`result` 共 31 个键：

```
documentRemainingDisplay, buddyOneBalanceAvailable, buddyOneRemainingDisplay,
combinedBalanceAvailable, combinedRemainingDisplay, preferredPool,
preferenceExplicitlySet, buddyOneBound, buddyOneVipActive, buddyOneVipExpireTime,
documentVipLevel, documentIdentity, documentPurchased, documentTask,
buddyOneBreakdownAvailable, buddyOneSubscription, buddyOneReward,
buddyOnePurchased, buddyOneOther, balanceTime, newlyCompletedTaskIds,
buddyOneStatusAvailable, buddyOneBindingStatusAvailable, preferredPoolAvailable,
buddyOneResourceSummary, documentTotalDisplay, buddyOneTotalAvailable,
buddyOneTotalDisplay, combinedTotalAvailable, combinedTotalDisplay, combinedRemaining
```

实测值（该账号为免费用户）：

| 字段 | 实测值 | 语义 |
|---|---|---|
| `documentVipLevel` | `1` | 套餐等级 NONE |
| `documentRemainingDisplay` | `"60.00"` | 文档积分余额 |
| `documentTotalDisplay` | `"60.00"` | 文档积分总量 |
| `documentIdentity` | `{remainingDisplay:"0.00", cycleGrantDisplay:"", nextExpireTime:"0", nextExpireAmountDisplay:"0.00"}` | 会员积分池：0（免费账号确无会员池，与逆向文档一致） |
| `documentPurchased` | `{remainingDisplay:"0.00", ...}` | 扩容包积分池：0 |
| `documentTask` | `{remainingDisplay:"60.00", cycleGrantDisplay:"", nextExpireTime:"1799819857", nextExpireAmountDisplay:"20.00"}` | 任务积分池 60，其中 20 将于 `1799819857`（Unix 秒）过期 |
| `buddyOneBound` | `false` | 未绑定 Buddy One |
| `buddyOneBalanceAvailable` | `false` | Buddy One 余额不可用 |
| `buddyOneResourceSummary` | `null` | 无分组明细 |
| `combinedBalanceAvailable` | `false` | 合并口径不可用 |
| `combinedTotalAvailable` | `false` | 同上 |
| `combinedRemaining` | `60` | 与文档积分相同（合并口径关闭时仍返回该值） |
| `preferredPool` | `0` | 未显式设置扣减池 |
| `preferenceExplicitlySet` | `false` | 用户未设置偏好 |
| `preferredPoolAvailable` | `true` | 接口支持偏好 |
| `balanceTime` | `"1797151716"` | 余额快照时间 |
| `newlyCompletedTaskIds` | `[]` | 无新完成任务 |

单位与文案结论：接口返回的都是「积分」，`remainingDisplay` 是已格式化字符串（两位小数），与逆向文档 §1.1 一致。

### 4.4 `/api/v6/agentgateway/*`：全部 11007

按任务顺序执行的 10 步里，第 4–10 步全部返回 HTTP 200 + 普通 JSON：

| 步骤 | 请求 | 状态码 | 响应体 |
|---|---|---|---|
| 4 | `POST /api/v6/agentgateway/chat?xsrf=<tok>` | 200 | `{"retcode":11007,"msg":"非法请求"}` |
| 5 | 同 thread 第二轮 | 200 | 同上 |
| 6 | 新 thread 推理问题 | 200 | 同上 |
| 7 | 长任务 + cancel | 200 | 同上（未拿到 `RUN_STARTED`，cancel 无法定位 thread） |
| 8 | `POST /api/v6/agentgateway/history` | 200 | 同上 |
| 9 | `POST /api/v6/agentgateway/runtimes` | 200 | 同上 |
| 10a | 不带 Origin/Referer 的 chat | 200 | 同上 |
| 10b | 不带 `utype` cookie 的 chat | 200 | 同上 |

`content-type: application/json`，不是 `text/event-stream`。响应头里仍有正常的 `x-trace-id`（如 `6ae70ba1107486355d8c9d72a8d27a02`），说明请求已进网关、被业务层拒绝。

---

## 5. SSE 帧格式实证

**本轮没有拿到任何 SSE 帧**。`/chat` 在业务错误时返回的是单行 JSON，不是 SSE：

```
{"retcode":11007,"msg":"非法请求"}
```

`live-chat-1.sse.txt` ~ `live-chat-compare-no-utype.sse.txt` 保存的就是这条原始帧（每文件 1 行，已脱敏）。

由此得到一条文档未覆盖的实测结论：

> `agentgateway/chat` 在 CSRF/业务错误时返回 **HTTP 200 + `application/json`**，而不是非 2xx 或 `RUN_ERROR` 帧。小程序端 `sseRequest` 只按 HTTP 状态码和「body 为空」判错（`78.js:503-512`），SSE 解析器对没有 `data:` 前缀的行直接丢弃（`74.js:15290-15296`），因此这类错误在客户端**不会产生任何可见错误**，只会表现为「请求完成但没有回复」。插件实现必须额外检查 `content-type` 与 `retcode`。

旁证（不是实测帧）：PC 网页 bundle `entry~main-pc.e7e60499.js` 内的调试 fixture 给出正常路径的事件顺序：

```
RUN_STARTED → TEXT_MESSAGE_CONTENT × N → CUSTOM{name:"CREDITS",value:{points:12}}
→ TEXT_MESSAGE_END → RUN_FINISHED
```

错误路径 fixture：

```
RUN_STARTED → RUN_ERROR{retcode:439907,message:"quota error"}
```

该 fixture 的 `match` 就是 `/api/v6/agentgateway/chat`，并注明「不发真实请求，由运行时以 SSE 回放，只有页内 embed 与小程序运行时生效」。这只是 mock 配置，**不能当抓包结论**，但可确认事件名与 `CUSTOM CREDITS` 的字段形状。

---

## 6. 上下文复用 / cancel / history / runtimes

| 项 | 状态 | 原因 |
|---|---|---|
| 上下文复用（同 thread 第二轮） | **未实测** | 首轮 chat 未拿到 `RUN_STARTED.threadId`（11007），没有可复用的 thread |
| cancel | **未实测** | 未产生 `TEXT_MESSAGE_CONTENT`，没有可取消的 run；`live-cancel.json` 记录未实测原因 |
| history | **未实测** | 返回 11007，响应体只有 `retcode`/`msg`，没有 `result.next_cursor`/`messages` |
| runtimes | **未实测** | 返回 11007，没有 `items`/`pagination` |
| readstream | **未实测** | 依赖 history 的 `next_cursor` 与在跑的 run，均不成立 |
| Referer/Origin/`utype` 是否被校验 | **未实测** | 10a/10b 两次对比同样返回 11007，11007 掩盖了变量差异，无法判定 |

未实测原因统一为：**用户不再配合扫码；11007 根因修复后没有复验机会**。

---

## 7. 错误码实证

| retcode | 触发条件（实测） | 响应形态 | 出处 |
|---|---|---|---|
| `0` | 登录态有效时 `cgi-bin` 与 `api/vipcenter`、`v2/vipcenter` | `{retcode:0,msg:"success"/"成功",result:{...}}` | 本文件 §4.1–4.3 |
| `11007` | `/api/v6/agentgateway/*` 在 `TOK` cookie 与 `xsrf` 不一致时 | HTTP 200 + `{"retcode":11007,"msg":"非法请求"}`，`content-type: application/json` | 本文件 §4.4 |

对照逆向文档：

- `11007` 对应 `deps/18.js` 的 `XSRF_ERROR = 11007`（`account.md` §2.2）。实测证实该码在网关层直接返回，且**不在** `439902`–`439907` 的聊天错误码区间内。
- `439902`–`439907`（含 `439907` 积分不足）本轮**未实测**。

---

## 8. 与逆向文档的对照

### 8.1 一致

| 文档结论 | 实测 |
|---|---|
| `GET /cgi-bin/online_docs/user_info?get_vip_info=1` 可用，读 `nick`/`avatar`/`tinyid`/`uin`/`vip` | 一致，且补全了完整键集 |
| `vip` 可能是 JSON 字符串，需 `JSON.parse` | 一致，实测就是字符串 |
| `POST /api/vipcenter/info/all` → `result.all.info.vip_level`，枚举 1=NONE/2=NORMAL/3=SUPER/4=PLUS | 一致，实测 `vip_level=1` |
| `status` 枚举 1=ClOSE/2=OPEN/3=EXPIRED，代码用 `===2` 判生效 | 一致，实测四个订阅对象均 `status=1` |
| `POST /v2/vipcenter/aitoken/get-v2` body `{}`，返回 `documentIdentity`/`documentPurchased`/`documentTask` 四字段 | 一致 |
| 免费账号没有「会员积分」池 | 一致，`documentIdentity.remainingDisplay="0.00"` |
| 任务积分是免费用户唯一可用池 | 一致，`documentTask.remainingDisplay="60.00"` |
| `nextExpireAmountDisplay` 表示下次过期数量 | 一致，实测 `20.00` 将于 `nextExpireTime` 过期 |
| Cookie 通道（`uid`/`uid_key`/`utype`）在 PC 上被接受 | 一致，`cgi-bin` 与 `vipcenter` 全部 200 |

### 8.2 不一致 / 需要修订

| 编号 | 文档现状 | 实测 | 建议修订 |
|---|---|---|---|
| D1 | `account.md` §2.2 把 `TOK`/`xsrf` 的生效范围写成「`https://docs.qq.com/cgi-bin/` 与 `https://docs.qq.com/online_docs_cgi/` 前缀」；`protocol.md` §2.2 写成「所有 `docs.qq.com`」 | `/api/v6/agentgateway/*` 也校验 `xsrf`，不匹配即 11007 | 以 `protocol.md` 为准，修订 `account.md` §2.2 的范围描述 |
| D2 | `protocol.md` §10.3 说 `TOK` 由客户端随机生成（`Math.random().toString(16).slice(2,10)`，最多 8 位） | PC 网页端的 `TOK` 是服务端下发的 **16 位 hex**；随机值能否通过**未复验** | 补充「PC 通道优先复用服务端下发的 TOK；不要同时发两个 TOK」 |
| D3 | 文档未覆盖「HTTP 200 + JSON 错误体」路径 | 实测 `chat` 错误时返回 HTTP 200 + `application/json` + `retcode` | 在 `protocol.md` §4.4 结束后补「业务错误可能直接返回 JSON，客户端会静默丢弃」 |
| D4 | `account.md` 未决 A5「`user_info` 完整键集（是否含 `uid`）」 | 实测含 `uid`，共 44 个键 | 用 §4.1 的键集关闭 A5 |
| D5 | 文档以 `vip.vip_level` 作为套餐等级唯一来源 | 同一响应内 `vip.vip_level=1` 而 `vip_info.vip_level=0`；`/api/vipcenter/info/all` 与 `aitoken/get-v2.documentVipLevel` 都是 `1` | 明确「以 `vip`（JSON 字符串）与 `vipcenter` 为准，`vip_info` 是旧口径」 |
| D6 | `quota.md` 未决 Q6「`documentVipLevel` 与 `info.vip_level` 是否总一致」 | 本账号两者都是 `1`，一致（单样本） | 部分回答 Q6，仍需更多账号 |
| D7 | `protocol.md` §10.2 把「PC Cookie 复用」列为推断 | `cgi-bin` 与 `vipcenter` 已证实可复用；`agentgateway` 因 11007 **未能证实** | 保留 `agentgateway` 为未决，不能升级为结论 |

---

## 9. 11007 根因（已定位，未复验）

### 9.1 实测请求头

第一轮 chat 请求实际发出的 Cookie：

```
Cookie: TOK=***; uid=***; uid_key=***; utype=***; wx_appid=***; DOC_SID=***; SID=***; TOK=***
```

`TOK` 出现两次：第一个是浏览器已有的服务端 TOK（16 位 hex），第二个是脚本追加的随机 TOK（8 位 hex）。`xsrf` 查询参数与 body `xsrf` 用的是随机值。

### 9.2 网页端证据

`docs.gtimg.com/desktop/static/js/entry~main-pc.e7e60499.js`（模块 71476，导出 `KC`）：

```js
function y(e){var t,i,n;return t=e,n=RegExp("(?:^|;+|\\s+)TOK=([^;]*)"),
void 0===t&&(t="undefined">typeof document?document.cookie:""),
(null==(i=t.match(n))?void 0:i[1])||""}
```

即 `xsrf` 就是 `TOK` cookie 的原值，前端自己**不生成**。同一 bundle 的 XSRF 兜底分支：

```js
n===b.bh.XSRF && ( ... document.cookie="TOK=; Path=/; Domain=."+e+"; Expires=Thu, 01 Jan 1970 00:00:01 GMT",
document.cookie="TOK=desktop2retry; Path=/; Domain=."+e,
"#xsrf-retry"!==location.hash && (location.hash="#xsrf-retry", location.reload()) )
```

说明：服务端只校验「Cookie `TOK` == `xsrf`」，值本身不需要是服务端签发的（常量 `desktop2retry` 也能通过）。

### 9.3 结论与修复

- 结论（强推断）：`TOK` 重复导致服务端取到第一个值，与 `xsrf` 不一致 → `11007`。
- 修复方案：`TOK` 只发一个，优先用浏览器 cookie 里的 `TOK`；`query xsrf`、`body xsrf`、`cookie TOK` 三处同值；先调一次不耗积分的 `runtimes` 预检，`retcode=0` 再测 chat。
- **未复验**：修复后的请求没有在真实登录态下发出过（用户不再扫码）。
- 未能排除的替代假设：第一轮请求也没带 `a_pk__*`/`a_sk__*`/`qimei`/`fingerprint` 等风险 cookie，若服务端对 `/api/v6/` 另做风控，也可能返回 11007。该假设同样未验证。

---

## 10. 积分消耗

| 时点 | `documentRemainingDisplay` |
|---|---|
| 实测前 | `60.00` |
| 6 次 chat 请求（全部 11007）之后 | `60.00` |
| 差值 | **0** |

结论：被 11007 拒绝的 chat 请求不扣积分。单次成功对话的积分成本仍**未知**（未实测）。

---

## 11. 未实测清单

| # | 项 | 原因 |
|---|---|---|
| 1 | `chat` 成功路径（HTTP 200 + `text/event-stream`） | 11007；修复后未复验 |
| 2 | SSE 帧的真实序列（`RUN_STARTED`/`TEXT_MESSAGE_*`/`CUSTOM CREDITS`/`RUN_FINISHED`） | 同上 |
| 3 | `RUN_STARTED.threadId` 是否等于 `runtime_id` | 同上 |
| 4 | 上下文复用（同 thread 第二轮是否记得上一轮） | 同上 |
| 5 | `cancel` 的响应与 SSE 是否立刻停止 | 同上 |
| 6 | `history` 的 `next_cursor`/`messages`/`display_state` | 同上 |
| 7 | `runtimes` 的 `items`/`pagination` | 同上 |
| 8 | `readstream` 的 cursor 语义 | 同上 |
| 9 | 服务端是否校验 `Referer`/`Origin`/`utype=wx`/`wx_openid` | 11007 掩盖变量差异 |
| 10 | `439902`–`439907` 错误码（含 `439907` 积分不足） | 未触发 |
| 11 | 默认模型 / 模型列表 / 上游供应商 | 未触发 |
| 12 | `feedback`、`runtime/artifacts`、`runtime/pin|rename|delete` | 不在本轮任务范围，且需 `thread_id` |

---

## 12. 原始文件索引

| 文件 | 内容 |
|---|---|
| `captures/live-user-info.json` | 4.1 的完整请求与响应（响应头已脱敏） |
| `captures/live-quota.json` | 4.2 `api/vipcenter/info/all` + 4.3 `aitoken/get-v2` |
| `captures/live-chat-1.sse.txt` | chat 第 1 轮原始帧（1 行 11007） |
| `captures/live-chat-2.sse.txt` | chat 第 2 轮（同 thread，未拿到 thread） |
| `captures/live-chat-3.sse.txt` | chat 第 3 轮（新 thread 推理题） |
| `captures/live-chat-cancel.sse.txt` | 长任务 + cancel 尝试 |
| `captures/live-chat-compare-no-headers.sse.txt` | 10a 不带 Origin/Referer |
| `captures/live-chat-compare-no-utype.sse.txt` | 10b 不带 `utype` cookie |
| `captures/live-history.json` | history 11007 |
| `captures/live-runtimes.json` | runtimes 11007 |
| `captures/live-cancel.json` | cancel 未实测说明 |
| `captures/live-requests.json` | 全部请求记录（URL、脱敏请求头、请求体、状态码、脱敏响应头、响应体） |

脱敏规则：`uid`/`tinyid`/`uin`/`nick` 保留前 2 后 2；`uid_key`/`DOC_SID`/`SID`/`TOK`/`openid`/`access_token`/`refresh_token`/`hashkey` 全掩码；`set-cookie` 与 `trpc-trans-info`（内含 `tdocs_sec_ticket`）整值替换为 `***`。仓库内不存在可用于登录的完整凭据。

---

## 13. 复现步骤（下一轮）

1. 启动受控 Chrome，`--remote-debugging-port=0` + 一次性 `--user-data-dir`，`Page.addScriptToEvaluateOnNewDocument` 注入 `navigator.webdriver=false`。
2. 只导航 `https://docs.qq.com/desktop`，轮询 `Storage.getCookies`，用 `user_info` 探测登录态（要求 `retcode=0` 且 `nick` 非空）。
3. 取浏览器 cookie 里的 `TOK` 作为唯一 `TOK`；`query xsrf` = `body xsrf` = `cookie TOK`。
4. 先 `POST /api/v6/agentgateway/runtimes` 预检 `retcode=0`（不耗积分），失败则改用 `TOK=desktop2retry` 重试一次。
5. 预检通过后再按 §4 的顺序测 chat / history / cancel，全程记录原始帧。
