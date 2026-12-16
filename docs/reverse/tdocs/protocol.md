# 腾讯文档微信小程序 AI 聊天链路（agentgateway）协议逆向

> 文中 wx 开头的 App ID（wxd45c635d754dbf59、wx02b8ff0031cec148、wx3e17776051baf153）是公开标识，不是密钥。登录需要用户扫码授权，App Secret 只在腾讯服务端。

逆向对象（只读源包）：

```
<微信小程序缓存>/腾讯文档
```

关键文件与规模：

| 文件 | 行数/大小 | 作用 |
|---|---|---|
| `packages/miniapp-home/deps/74.js` | 21970 行 / 907KB | workspace-kit「agent-kit」全套实现：SSE 客户端、事件归约、会话管理、runtimes/cancel/history/artifacts/feedback、附件、推荐问题、语音 |
| `packages/miniapp-home/deps/78.js` | 约 1800 行 | 宿主注入层：`httpRequest`/`sseRequest` 实现、chatbox 宿主工厂、docsMeta（channel）定义 |
| `packages/miniapp-home/home-v2/home-v2.js` | 页面 | 唯一原生的 AI 聊天页（home-v2），有 `full` 与 `sheet` 两种呈现 |
| `deps/18.js` | 共享依赖 | 请求工厂（URL 重写、Cookie 注入、TOK/xsrf、错误码）、登录态类 |
| `deps/9.js` | 共享依赖 | 请求核心 `dispatch`：默认 header、null 清理、wx.request 调用 |
| `plugin_/wx3e17776051baf153/utils/speechRecognizerV2.js` | 插件 | 腾讯云 ASR WebSocket（语音输入） |

证据等级（本文每条结论都标注）：

- **反编译实证**：代码里能读到调用点、字段构造或字段读取点。
- **抓包实证**：本包内没有抓包文件，本轮未产生。
- **配置实证**：`app.json`/静态常量直接给出。
- **推断**：多处代码交叉指向，但无直接调用点，或需要服务端行为才能成立。
- **未决**：本包内无法确认。

---

## 0. 结论速览

| # | 结论 | 证据等级 |
|---|---|---|
| 1 | AI 聊天只有一个入口：`POST https://docs.qq.com/api/v6/agentgateway/chat`，响应是 AG-UI 协议的 SSE 流；客户端用 `wx.request` 的 `enableChunked` 增量读取 | 反编译实证 `74.js:15595`、`78.js:436-457` |
| 2 | 断线续读用 `POST /api/v6/agentgateway/readstream`，body `{thread_id, cursor}`；`cursor` 来自 `history` 响应的 `result.next_cursor` | 反编译实证 `74.js:15456-15535`、`74.js:15580-15591` |
| 3 | `thread_id` 与 `runtime_id` 是同一个标识：首轮 `RUN_STARTED.threadId` 返回，之后用于 history/cancel/artifacts/delete/rename/pin | 反编译实证 `74.js:15445`、`74.js:16952-16976`、`74.js:21641-21649` |
| 4 | 客户端**不传模型**，也没有模型列表接口；服务端接受可选顶层 `model:{model_id}`：`auto`→`hy4-flash-free`，`deepseek-v4.1-flash` 与 `deepseek-v4-pro` 可固定，`hy4-flash-free` 返回 439923；目录外 id 原样发 `model_id` 由上游判定 | 反编译实证 `74.js:15421-15450`、`74.js:10541`；抓包实证 `live2.md` §11、§12、`live-20261216.md` |
| 5 | 鉴权是 Cookie：`uid`、`uid_key`、`utype`（微信下为 `wx`）加 `wx_appid/wx_openid/wx_unionid`（有则带）；另有 CSRF 双提交 `TOK` Cookie + `xsrf` 查询参数 + `xsrf` body 字段 | 反编译实证 `deps/18.js:10646-10660`、`deps/18.js:8394-8418`、`deps/18.js:9721-9740` |
| 6 | 没有 md5/sha/ticket 之类签名算法。agentgateway 请求头只有 `Content-Type`、`Accept`（SSE），其余由微信注入 | 反编译实证 `74.js:15346-15352`、`deps/18.js:3737-3753` |
| 7 | SSE 事件名不是 `message/delta/done`，而是 AG-UI 的 `RUN_STARTED` / `TEXT_MESSAGE_CONTENT` / `TOOL_CALL_*` / `CUSTOM` / `RUN_FINISHED` / `RUN_ERROR` 等，且事件名写在 data JSON 的 `type` 字段里 | 反编译实证 `74.js:13725-13738`、`74.js:15318-15328` |
| 8 | `X-Trace-Id` 只从**响应头**读取，随后以 `CUSTOM` 事件 `docs-chatbox/trace-id` 注入流，作用是替换本地 user 消息 id；该 id 就是反馈接口的 `message_id` | 反编译实证 `74.js:15159`、`74.js:15355-15370`、`74.js:14745-14776`、`74.js:18816-18828` |
| 9 | 业务错误码集中在 `439902`–`439907`；`439907` 是积分不足；`439923` 所选模型不存在或未开放、`439966` 对话内容超出模型上限（2026-12-13 实测）；`439960`–`439999` 其余为服务端附加错误，客户端静默吞掉 | 反编译实证 `74.js:18505-18524`、`74.js:18675-18715`；抓包实证 `live2.md` §10–§12 |
| 10 | 网关是 docs.qq.com 自有 `/api/v6/agentgateway`，本包内没有任何 WorkBuddy / 元宝转发证据；WorkBuddy 只出现在「分享到 WorkBuddy」 | 反编译实证（全包检索，§11） |
| 11 | 小程序内本地文件上传已下线（`MpFileService.uploadLocalFile` 直接报错），附件只支持「腾讯文档在线文档」与微信聊天文件导入页 | 反编译实证 `74.js:15650-15673` |
| 12 | 原线索里的 `tux-meter-sdk.js` 是 TUX 问卷/触达 SDK（`tux.qq.com`），不是混元计量 | 反编译实证 `home-v2.js:6487-6504`、`tux-meter-sdk.js:168` |

---

## 1. 请求栈（传输层）

### 1.1 域名与 URL 拼接

- 请求工厂 `T(e, t)`（`deps/18.js:3737`）的第一个中间件把相对 URL 拼到 `https://` + 当前域名上；默认域名是 `docs.qq.com`（`deps/18.js:2081`、`deps/18.js:3739`）。SaaS 租户是 `saas.docs.qq.com`。
- 因此源码里的字面量 `/api/v6/agentgateway/chat` 实际请求为 `https://docs.qq.com/api/v6/agentgateway/chat`。
- **反编译实证**。

### 1.2 请求核心

`deps/9.js` 的 `dispatch`：

- `header: n || {}`（`deps/9.js:305-310`）：即使调用方不传 header，也一定是空对象；这是后面 Cookie 注入能生效的前提。
- `data: b(r)`（`deps/9.js:299`、`deps/9.js:322`）：发送前递归删除 `null`/`undefined` 字段。
- 微信且基础库 ≥3.3.3 时自动加 `useHighPerformanceMode: true`；≥2.10.4 时加 `enableHttp2: true`（`deps/9.js:311-313`）。
- 最终调用被 Proxy 包裹的 `wx.request`（`deps/4.js:1339-1400`）。
- **反编译实证**。

### 1.3 SSE 请求封装

宿主向 agent-kit 注入两个函数（`74.js:1256-1287` 的全局依赖表 `__AI_KIT_GLOBAL_DEPS__`；注入点 `78.js:816-823`）：

- `httpRequest({url, method, data, headers})`：普通请求，返回 `{statusCode, data, header}`（`78.js:273-317`）。
- `sseRequest({url, body, headers}, handlers)`：流式请求（`78.js:319-522`）。

`sseRequest` 的行为：

| 项 | 值 | 证据 |
|---|---|---|
| 方法 | 固定 `POST` | `78.js:440` |
| 超时 | `900000` ms（15 分钟） | `78.js:443` |
| 读取方式 | `enableChunked: true`，`onChunkReceived` 逐块解码 | `78.js:457-461` |
| 编码 | 自建 UTF-8 增量解码（处理跨块的多字节字符） | `78.js:340-370` |
| 响应头 | `onHeadersReceived` 回调，用于取 `x-trace-id` | `78.js:461-465` |
| 中止 | `requestTask.abort()` | `78.js:520` |
| 非 2xx | `onError("Chatbox SSE request failed with status N")` | `78.js:506` |
| 空响应 | `onError("Chatbox SSE response contained no data")` | `78.js:509` |
| 请求头 | `Content-Type: application/json`、`Accept: text/event-stream` | `74.js:15346-15352` |

- **反编译实证**。
- 注意：`app.json` 里的全局 `networkTimeout.request` 是 30000ms，但 SSE 显式传了 `timeout: 9e5`，所以聊天不受 30s 限制；普通 JSON 接口仍受 30s 限制（未显式覆盖）。**反编译实证/推断**（wx 行为）。

### 1.4 空闲超时

客户端对 SSE 有 60 秒「无数据」空闲超时：每收到一个 chunk 重置，超时后主动 abort 并抛 `network timeout (no data for 60000ms)`（`74.js:15333-15340`）。该文案会进入错误提示与埋点（`74.js:10696-10704`）。

- **反编译实证**。

---

## 2. 鉴权

### 2.1 Cookie 组成

`deps/18.js:10646-10660`（微信租户登录态类）：

```
getAPICookieEntries() => {
  uid, uid_key, utype,
  ...wxUserInfo        // wx_appid / wx_openid / wx_unionid（存在才带）
}
```

- `utype`：微信/企微环境且非 QQ 环境时为 `"wx"`，否则 `"qq"`（`deps/18.js:10678-10680`）。
- Cookie 名映射：SaaS 租户为 `TDOCS_UID/TDOCS_UID_KEY/TDOCS_UTYPE`，微信租户为 `uid/uid_key/utype`（`deps/18.js:8030-8043`）。
- 注入中间件（`deps/18.js:9721-9740`）：仅当 host 属于 `docs.qq.com`、`group.docs.qq.com`、`saas.docs.qq.com` 时，把 `getAPICookieEntries()` 合并进 `request.header.cookie` 对象。
- 序列化中间件（`deps/18.js:9653-9670`）：把 cookie 对象拼成 `k=v; k2=v2` 字符串；并尝试附加 `txdoc_pwd_token`（来自本地 storage）。

最终请求头里的 Cookie 形如：

```
uid=<uid>; uid_key=<uidKey>; utype=wx; wx_appid=<...>; wx_openid=<...>; wx_unionid=<...>; TOK=<8位hex>
```

（`wx_*` 与 `TOK` 视情况出现。）

- **反编译实证**。

### 2.2 CSRF：TOK + xsrf 双提交

中间件 `deps/18.js:8394-8418`，对以 `https://docs.qq.com/`、`https://group.docs.qq.com/`、`https://saas.docs.qq.com/`、`https://wenku.docs.qq.com/` 开头的 URL 生效：

**小程序侧**（反编译实证，`deps/18.js:8394-8418`）：客户端随机生成 `TOK`，同时写三处。

```js
r = Math.random().toString(16).slice(2, 10);   // 客户端随机 hex，最多 8 位（通常 8 位）
request.header.cookie.TOK = r;
request.url = appendQuery(request.url, { xsrf: r });
if (request.data) request.data.xsrf = r;
```

**PC 网页侧**（抓包实证，`live.md` §2.2、§9.2）：

- `docs.qq.com` 在页面响应里下发 `Set-Cookie: TOK=<16 位 hex>; domain=.docs.qq.com`；网页 bundle 的 `KC()` 直接读 `TOK` cookie 当 `xsrf`，前端不生成。
- `live2` 复测：Cookie 只带一个 `TOK`（取 `docs.qq.com` 域，16 位 hex），`query xsrf`、`body xsrf` 与它同值，`runtimes` 预检 `retcode=0`。

因此：

- URL 实际为 `.../chat?xsrf=<tok>`。
- body 顶层多一个 `xsrf: "<tok>"` 字段（对象 body 时）。
- Cookie 里多 `TOK=<tok>`。
- 三处必须一致（服务端双提交校验）。**抓包实证**（PC）/ **反编译实证**（小程序）；小程序侧代码只证明三处同源随机值。
- SSE 请求同样命中：`sseRequest` 把真正的 `wx.request` 作为 `dispatch` 的末端 agent 传入（`78.js:436-447`），中间件链先执行（`deps/9.js:300-330`），所以 Cookie 与 xsrf 注入对 `chat`/`readstream` 生效。

### 2.3 请求头

agentgateway 代码显式设置的只有：

| 头 | 值 | 证据 |
|---|---|---|
| `Content-Type` | `application/json`（SSE 与普通 POST） | `74.js:15347` |
| `Accept` | `text/event-stream` | `74.js:15348` |

未设置 `Referer`、`Origin`、`User-Agent`、`X-Trace-Id`。`wx.request` 由微信客户端自动补 `Referer`（形如 `https://servicewechat.com/<appid>/<ver>/page-frame.html`）与 UA。**推断**（微信运行时行为，代码未设置）。

### 2.4 无签名算法

- 请求链路的中间件只有：域名重写、URL 规范化、cgi-bin 表单 content-type、TOK/xsrf、登录 Cookie、测试环境 routeProxyCookie、Cookie 序列化、docType 转换（仅 handover）、性能埋点、retcode 错误处理、日志（`deps/18.js:3737-3771`）。
- 没有任何 md5/sha/hmac/ticket/signature 计算参与 agentgateway 请求。
- ASR 是唯一有 HMAC-SHA1 签名的链路（腾讯云 ASR，§10.5）。
- **反编译实证**。

### 2.5 业务错误码与登录失效

请求工厂的错误中间件（`deps/18.js:3762-3770`）从响应体取 retcode，优先级：

```
cgicode || cgiCode || retcode || retCode || ret || code || 0
```

命中以下值时打印「请求发生登录态错误，重新登录」并触发重新登录：`11000, 11004, 11005, 11006, 100000, 12100`（`deps/18.js:3763`）。

- **反编译实证**。

实测错误码（本轮，脚本临时目录，帧未入库，可复现）：

| 场景 | HTTP | 响应/流 | retcode | msg |
|---|---|---|---|---|
| 无 cookie 调 chat | 200 | JSON | `12100` | 尚未登录 |
| 假 thread_id | 200 | SSE `RUN_ERROR` | `11510` | runtime not found |
| 缺 messages | 200 | SSE `RUN_ERROR` | `11607` | messages is required |
| 6 个 runtimes 并发 | 200 | JSON | `0` | 成功；未触发限流 |

- `12100` 同时出现在代码的登录失效码列表中（`deps/18.js:3763`），本轮实测一致。
- `4399xx` 系本轮未触发，仍保留代码映射（§4.6）。

---

## 3. 接口逐个

> 所有接口都是 `POST`，Host 为 `docs.qq.com`（SaaS 为 `saas.docs.qq.com`），body 为 JSON，响应为 `{retcode, msg, result}`（聊天/续读为 SSE 例外）。每个 body 都会被注入 `xsrf` 字段（§2.2）。
>
> 下文的「全量键」指**客户端实际读取到的键**；服务端可能还返回客户端未使用的字段，本包无法枚举。字段语义只按代码读取点解释，不按名字猜测。

### 3.1 聊天：`POST /api/v6/agentgateway/chat`

字面量：`74.js:15595`（`DEFAULT_AGENT_URL`）、`74.js:17091`（`np.CHAT`）。
调用函数：`MpAgentService.query()`（`74.js:15404-15455`）→ `sseRequest`。
另一处调用：`ip()`（`74.js:17124-17134`），用于提交 AskUserQuestion 答案。

请求 body（客户端构造，`74.js:15421-15449`）：

| 字段 | 类型 | 必填 | 说明 | 证据 |
|---|---|---|---|---|
| `thread_id` | string | 是 | 首轮为 `""`；后续为服务端返回的 thread id | `74.js:15421` |
| `messages` | array | 是 | **只放最后一条 user 消息**（倒序找第一个 `role==="user"`），不是全量历史 | `74.js:15425-15433` |
| `messages[].role` | string | 是 | 固定 `"user"`（答案提交时为 `"tool"`，见下） | `74.js:15429` |
| `messages[].content_parts` | array | 是 | camelCase `contentParts` 被递归转成 snake_case | `74.js:15430`、`74.js:8580-8660` |
| `contexts` | array | 客户端总是带；实测后续轮可省略 | 客户端构造长度为 1；live2 同 thread 第二轮不带 `contexts` 仍 200 + SSE | `74.js:15438`、`live2.md` §3.2 |
| `contexts[0].channel` | string | 是（客户端总是带） | 取自 `docsMeta.channel`：`"home"` 或 `"desktop"` | `74.js:15422-15424`、`78.js:723-731` |
| `contexts[0].params` | string | 是 | `JSON.stringify(docsMeta)`，即 `{"channel":"home","fileId":""}`；有隐藏上下文时加 `hiddenContext` | `74.js:15424-15428` |
| `resume` | array | 否 | 代码支持但当前构建无调用点（未知语义） | `74.js:15434-15436` |
| `toolResults` | array | 否 | 同上（`ToolExecutor.executeBatch` 会产生 `{resume, toolResults}`，但没有传回 `query`） | `74.js:14827-14829`、`74.js:15436-15438` |
| `xsrf` | string | 是 | 中间件注入 | `deps/18.js:8411-8416` |

`content_parts` 元素类型（客户端可产出）：

| `type` | 结构 | 来源 | 证据 |
|---|---|---|---|
| `text` | `{type:"text", text}` | 输入框文本 | `74.js:13545-13590` |
| `reminder` | `{type:"reminder", text}` | 隐藏上下文/模板 hiddenPrompt | `74.js:15097-15115`、`74.js:15410-15419` |
| `local_file` | `{type:"local_file", local_file:{filename, ext, local_path}}` | 本地文件（桌面 attach 模式） | `74.js:11103-11112`、`74.js:11472-11482` |
| `online_doc` | `{type:"online_doc", online_doc:{file_id, title, mime_type, url}}` | 腾讯文档在线文档 | `74.js:11484-11495`、`78.js:40-52` |
| `template` | `{type:"template", template:{template_id, title, description, covers}}` | AI 模板 | `74.js:11298-11313` |
| （无）图片/选区 | 图片与选区**不是** part，被内联成 XML 文本：`<docs-ai-image filename="..." mime-type="...">url</docs-ai-image>`、`<docs-ai-selection label="...">...</docs-ai-selection>` | `74.js:13531-13543`、`74.js:13595-13606` |

首轮实际报文示例（按代码重建，非抓包）：

```json
{
  "thread_id": "",
  "messages": [
    {
      "role": "user",
      "content_parts": [
        {"type": "text", "text": "帮我总结这份合同"},
        {"type": "online_doc", "online_doc": {"file_id": "300000000$xxxxxxxx", "title": "合同.docx", "mime_type": "application/vnd.tdocs-apps.doc", "url": ""}}
      ]
    }
  ],
  "contexts": [
    {"channel": "home", "params": "{\"channel\":\"home\",\"fileId\":\"\"}"}
  ],
  "xsrf": "1a2b3c4d"
}
```

提交 AskUserQuestion 答案时的 body（`74.js:17044-17057`）：

```json
{
  "thread_id": "<thread>",
  "messages": [
    {
      "role": "tool",
      "toolCallId": "<toolCallId>",
      "content": "{\"问题id\":\"答案\"}",
      "answer_token": "<服务端下发的 answer_token>"
    }
  ],
  "xsrf": "<hex>"
}
```

注意此处 `toolCallId` 是 camelCase（没有走 snake 转换），与普通 user 消息的 `content_parts` 不一致，属实现原有行为。**反编译实证**。

响应：`text/event-stream`，见 §4。

错误：

- HTTP 非 2xx：客户端报 `Chatbox SSE request failed with status N`（`78.js:506`）。
- 流内 `RUN_ERROR`：见 §4.6。
- 服务端业务错误码：见 §2.5 与 §4.6。

### 3.2 续读：`POST /api/v6/agentgateway/readstream`

字面量：`74.js:15595`（`DEFAULT_READ_STREAM_URL`）。
调用函数：`MpAgentService._resume(threadId, cursor)`（`74.js:15580-15591`），由 `restore()` 内部调用。

请求 body：

| 字段 | 类型 | 必填 | 说明 | 证据 |
|---|---|---|---|---|
| `thread_id` | string | 是 | 要续读的会话 | `74.js:15581-15583` |
| `cursor` | string | 否 | 来自 `history` 的 `result.next_cursor`；无 cursor 时不带该键 | `74.js:15582-15584`、`74.js:15533` |
| `xsrf` | string | 是 | 中间件注入 | `deps/18.js:8411-8416` |

响应：与 chat 相同的 SSE 事件流。**反编译实证**（同一个 `Wl` 流解析/消费管线）。

实测（已完成 thread、无 cursor）：返回 SSE；先回放历史，出现 `HISTORY_END`，再以 `RUN_FINISHED` 结束。客户端代码不处理 `HISTORY_END`（按未知 `type` 忽略）。

### 3.3 会话列表：`POST /api/v6/agentgateway/runtimes`

字面量：`74.js:15133`、`74.js:17092`。
调用函数：`rp()`（`74.js:17101-17122`）；业务层 `MpSessionService.listPaged()`（`74.js:21497-21527`）；列表刷新 `SessionList.refresh()`（`74.js:1638-1646`，page=1, pageSize=50）。

请求 body：

| 字段 | 类型 | 必填 | 说明 | 证据 |
|---|---|---|---|---|
| `page` | number | 是 | 从 1 开始 | `74.js:21505`、`74.js:1644` |
| `page_size` | number | 是 | 客户端用 50 | `74.js:21506` |
| `channel` | string | 是（客户端总是带） | `home`/`desktop`；取 `docsMeta.channel` | `74.js:21507`、`74.js:21627-21629` |
| `file_id` | string | 否 | `docsMeta.fileId`（小程序内为空） | `74.js:21508`、`74.js:21624-21626` |
| `combined_channels` | string[] | 否 | `ep()` 在 channel 为 `home`/`desktop` 时补另一个渠道：`["home","desktop"]` | `74.js:17084-17090` |
| `xsrf` | string | 是 | 中间件注入 | 同上 |

响应：

```json
{
  "retcode": 0,
  "msg": "",
  "result": {
    "items": [
      {
        "runtime_id": "string",
        "runtime_name": "string",
        "updated_at": "string",
        "pinned": true,
        "artifacts": [ /* 可选，结构与 artifacts 接口一致 */ ],
        "display_state": "in_progress|needs_input|done|failed"
      }
    ],
    "pagination": { "page": 1, "page_size": 50, "total": 0, "total_pages": 0 }
  }
}
```

字段读取点：`74.js:21641-21649`（`Sy`）、`74.js:21512-21520`。**反编译实证**。

错误：`retcode !== 0` 时抛出 `MpSessionService` 错误，页面走错误采集（`74.js:21511-21513`）。

### 3.4 删除会话：`POST /api/v6/agentgateway/runtime/delete`

字面量：`74.js:15134`、`74.js:17093`。
调用函数：`MpSessionService.remove(runtimeId)`（`74.js:21529-21547`）。

请求：`{runtime_id: string}`（+`xsrf`）。响应：`{retcode, msg}`。`retcode !== 0` 只记日志（`74.js:21541-21543`）。**反编译实证**。

### 3.5 重命名：`POST /api/v6/agentgateway/runtime/rename`

字面量：`74.js:15135`、`74.js:17094`。
调用函数：`MpSessionService.updateTitle(runtimeId, name)`（`74.js:21555-21577`）。

请求：`{runtime_id: string, runtime_name: string}`（+`xsrf`）。响应：`{retcode}`；`0` 视为成功（`{ok:true}`）。**反编译实证**。

### 3.6 置顶：`POST /api/v6/agentgateway/runtime/pin`

字面量：`74.js:15136`、`74.js:17095`。
调用函数：`MpSessionService.pin(runtimeId, pinned)`（`74.js:21592-21612`）。

请求：`{runtime_id: string, pinned: boolean}`（+`xsrf`）。响应：`{retcode}`；`0` 视为成功。成功后刷新列表（`74.js:1702-1713`）。**反编译实证**。

### 3.7 取消：`POST /api/v6/agentgateway/cancel`

字面量：`74.js:15137`、`74.js:17096`。
调用函数：`MpAgentService.abort()`（`74.js:15552-15578`）；上层 `AgentController.abort()`（`74.js:14958-14978`）。

请求：`{thread_id: string}`（+`xsrf`）。响应：`{retcode}`；`retcode === 0` 返回 `true`。无 thread id 时直接返回 `false`，不发请求。

实测（主对话，脚本临时目录，帧未入库，可复现）：生成 19 秒时发 cancel，返回 HTTP 200 + `{"retcode":0,"msg":"成功"}`；之后流在 72 字文本内结束。说明 cancel 被接受并能截断生成。

语义（客户端侧）：

1. 先取消 SSE 订阅（`_pipeline.unsubscribe()`）。
2. 若当时状态是 `generating`，本地追加一条 error part「用户已取消」。
3. 再 POST cancel。
4. 状态置 `ready`。

`dispose()` 也会调用 `abort()`（`74.js:15579-15583`）。**反编译实证**。

### 3.8 历史：`POST /api/v6/agentgateway/history`

字面量：`74.js:15138`、`74.js:17097`。
调用函数：`MpAgentService.restore(threadId)`（`74.js:15456-15480`）；上层 `AgentController.restore()`（`74.js:14938-14957`）。

请求：`{thread_id: string, channel?: string}`（+`xsrf`）。

响应：

```json
{
  "retcode": 0,
  "msg": "",
  "result": {
    "messages": [
      {
        "id": "string",
        "role": "user|assistant|tool|...",
        "content": "string",
        "content_parts": [ /* 可选，优先生效 */ ],
        "name": "string?",
        "tool_call_id": "string?",
        "tool_calls": [ {"id":"", "type":"function", "function": {"name":"", "arguments":""}} ]
      }
    ],
    "display_state": "in_progress|needs_input|done|failed",
    "next_cursor": "string"
  }
}
```

字段读取点：`74.js:15480-15534`（逐个 role 映射）、`74.js:15533`（display_state / next_cursor）。注意：整条消息先做 snake→camel 递归转换再读，所以线上字段是 `content_parts`、`tool_call_id`、`tool_calls`。**反编译实证**。

实测（已完成 thread）：`retcode 0`；`result` 顶层键为 `type/messages/timestamp/display_state/turn_id/next_cursor/session_settings`；`display_state:"done"`，5 条消息，`next_cursor` 为空。客户端只读 `messages/display_state/next_cursor`，其余键忽略。

后续动作：

- `display_state` 为 `in_progress` 或 `needs_input` → 认为服务端还有在跑的 run，调用 `_resume(threadId, next_cursor)` 接上 `readstream`（`74.js:15533`）。
- 否则只回放 `MESSAGES_SNAPSHOT`。

### 3.9 会话产物：`POST /api/v6/agentgateway/runtime/artifacts`

字面量：`74.js:16906`。
调用函数：`getRuntimeArtifacts(runtimeId)`（`74.js:16892-16920`），`runtimeId` 取自 `threadId$`（`74.js:16952-16976`）。

请求：`{runtime_id: string}`（+`xsrf`）。

响应：`result.artifacts[]`：

| 字段 | 类型 | 说明 | 证据 |
|---|---|---|---|
| `file_id` | string | 文件 id | `74.js:16913-16919` |
| `title` | string | 标题 | 同上 |
| `url` | string | 访问地址 | 同上 |
| `mime_type` | string | MIME | 同上 |
| `create_time_ms` | number | 创建时间（毫秒） | 同上 |
| `size` | number? | 大小，可选；客户端不读该接口的该字段，但 CUSTOM ARTIFACTS 会读 | `74.js:13937-13948` |

`retcode !== 0` 时返回空数组（`74.js:16907-16909`）。**反编译实证**。

### 3.10 反馈：`POST /api/v6/agentgateway/feedback`

字面量：`74.js:18907`。
调用函数：`mg(e)`（`74.js:18899-18910`）；业务层 `FeedbackService.submit()`（`74.js:18815-18830`）。

请求 body：

| 字段 | 类型 | 必填 | 说明 | 证据 |
|---|---|---|---|---|
| `message_id` | string | 是 | 该轮 **user 消息 id**（已被 traceId 替换），不是 assistant 消息 id | `74.js:18820-18821`、`74.js:18835-18850` |
| `thread_id` | string | 是 | 会话 id | `74.js:18821` |
| `feedback_type` | string | 是 | `""` / `"like"` / `"dislike"`；`""` 表示取消 | `74.js:18799-18810` |
| `feedback_reasons` | string[] | 否 | 仅在 dislike 且非空时带 | `74.js:18823-18825` |
| `feedback_comment` | string | 否 | 仅在 dislike 且非空时带 | `74.js:18826-18828` |
| `channel` | string | 否 | `docsMeta.channel` | `74.js:18827-18829` |
| `xsrf` | string | 是 | 中间件注入 | 同上 |

响应：`{retcode, msg}`；`retcode !== 0` 抛错（`74.js:18905-18907`）。**反编译实证**。

---

## 4. SSE 协议

### 4.1 帧格式

客户端使用标准 SSE 解析器（`74.js:15166-15317`），支持：

| 行 | 处理 | 证据 |
|---|---|---|
| `data: <json>` | 累积，多行用 `\n` 拼接；空行时触发一次事件 | `74.js:15276-15279` |
| `event: <name>` | 记录事件名，但**消费端不使用**；只在最终解析结果里带出 | `74.js:15273-15275` |
| `id: <id>` | 记录，不去重、不回传 | `74.js:15279-15281` |
| `retry: <n>` | 解析但 `onRetry` 默认空函数，不重连 | `74.js:15282-15288` |
| 以 `:` 开头的注释行 | 忽略（`onComment` 默认空函数） | `74.js:15253-15256` |
| 其他未知字段 | 走 `onError` 但继续解析 | `74.js:15290-15296` |
| 空行 | 结束当前事件 | `74.js:15210-15220` |
| BOM | 首块剥掉 UTF-8 BOM | `74.js:15301` |
| 换行 | 同时兼容 `\r\n` 与 `\n` | 解析器 `g()`/`j()` |

关键点：

- **事件类型不在 `event:` 行，而在 data JSON 的 `type` 字段**。回调里只做 `JSON.parse(e.data)`，然后要求 `typeof parsed.type === "string"`，否则丢弃并记日志（`74.js:15318-15328`）。
- 因此服务端发不发 `event:` 行都不影响客户端。
- 注释行仍被解析器忽略（`: ...`）；但实测服务端心跳**不是**注释行，而是 `type:"CUSTOM"`、`name:"heartbeat"`、`value:null` 的 data 帧，约 5001ms 一帧（见 §4.3；`live2.md` §3.1、§6）。

### 4.2 事件枚举

事件集与 AG-UI 的命名一致（`RUN_STARTED`/`TEXT_MESSAGE_*`/`TOOL_CALL_*`/`MESSAGES_SNAPSHOT`/`CUSTOM`）。**「AG-UI」这个协议名是推断**；下面的事件名、字段与消费行为全部是反编译实证（`74.js:13725-13738`）。

| `type` | 客户端读取的字段 | 客户端行为 | 证据 |
|---|---|---|---|
| `RUN_STARTED` | `threadId` | 写入 `threadId$` 并 complete；没有 `threadId` 记 error | `74.js:15445-15448` |
| `RUN_FINISHED` | 无 | 结束本次消费（unsubscribe，状态回 ready） | `74.js:14754-14756` |
| `RUN_ERROR` | `message`、`code`、`retcode` | 追加 error part，结束消费 | `74.js:15059-15125`、`74.js:18505-18524` |
| `TEXT_MESSAGE_START` | `messageId`、`role?` | 新建 text part；`role==="user"` 的忽略 | `74.js:13790-13837` |
| `TEXT_MESSAGE_CONTENT` | `messageId`、`delta` | 追加文本 | 同上 |
| `TEXT_MESSAGE_END` | `messageId` | 结束 text part（不做额外动作） | 同上 |
| `TEXT_MESSAGE_CHUNK` | `messageId?`、`delta`、`role?` | 合并式增量，追加文本 | 同上 |
| `REASONING_START` | `messageId` | 新建 reasoning part | `74.js:13745-13790` |
| `REASONING_MESSAGE_START` | `messageId` | 同上 | 同上 |
| `REASONING_MESSAGE_CONTENT` | `messageId`、`delta` | 追加思考文本 | 同上 |
| `REASONING_MESSAGE_END` | `messageId` | 结束 | 同上 |
| `REASONING_MESSAGE_CHUNK` | `messageId?`、`delta` | 合并式增量 | 同上 |
| `REASONING_END` | `messageId` | 结束 | 同上 |
| `TOOL_CALL_START` | `toolCallId`、`toolCallName`、`parentMessageId?`、`toolDescription?` | 新建 tool part | `74.js:13837-13920` |
| `TOOL_CALL_ARGS` | `toolCallId`、`delta` | 累加 `function.arguments` JSON 字符串 | 同上 |
| `TOOL_CALL_END` | `toolCallId` | 结束；若是已注册的 in-stream 工具则立即执行 | `74.js:14760-14770` |
| `TOOL_CALL_CHUNK` | `toolCallId?`、`delta`、`toolCallName?`、`toolDescription?`、`parentMessageId?` | 合并式增量 | 同上 |
| `TOOL_CALL_RESULT` | `messageId`、`toolCallId`、`content` | 给对应 tool part 填 `result`；实测 `content` 只有执行元数据（`exitCode`/`stdout_bytes` 等），不含 stdout 原文（live2 工具轮） | `74.js:14009-14016`、`live2.md` §3.4 |
| `MESSAGES_SNAPSHOT` | `messages[]` | 整体替换消息列表（history 回放也用这条） | `74.js:14002-14008`、`74.js:15487-15492` |
| `HISTORY_END` | 未读取 | 客户端未处理；readstream 历史回放结束时出现 | 主对话实测 |
| `CUSTOM` | `name`、`value` | 按 name 分发（见 §4.3） | `74.js:14024-14031` |
| （实测公共字段） | `timestamp`、`threadId`；部分 `CUSTOM` 另带 `offset`、`epoch` | 客户端代码不读这些字段 | 抓包实证 `live2.md` §3.1、§6 |

以上全部为**反编译实证**（客户端实际读取点）。服务端可能还发客户端不认识的 `type`，会被忽略（`Jc`/`yl` 白名单，`74.js:13996-14040`、`74.js:14620-14669`）。

实测观察（抓包实证，`live2.md` §3.1、§6）：

- **推理默认开启**：`REASONING_*` 不是推理题专属；普通问候也有（live2 文本轮 45 帧 / 276 字符）。

### 4.3 `CUSTOM` 事件枚举

| `name` | `value` 结构 | 客户端行为 | 证据 |
|---|---|---|---|
| `docs-chatbox/trace-id` | `string` | 把本轮 user 消息 id 改写成 traceId；同时用于「消息信息」展示 | `74.js:14709`、`74.js:14745-14775` |
| `ARTIFACTS` | `{artifacts:[{file_id,title,url,mime_type,size?,create_time_ms?}]}` | 追加 artifacts part | `74.js:13924-13935`、`74.js:14260-14272` |
| `CREDITS` | `{points, points_display}` | 追加 credits part（final） | `74.js:13937-13960`、`74.js:14273-14284` |
| `CREDITS_UPDATE` | `{points_display}` | 更新 credits part（update 阶段） | 同上 |
| `FEEDBACK` | `{feedback_type, feedback_reasons?, feedback_comment?}` | 追加/替换 feedback part | `74.js:13962-13971`、`74.js:14285-14295` |
| `TURN_MODEL` | `{model_id, response_model_id, response_model_name}` | 客户端未处理（无对应分支）。实测首帧 `model_id:"auto"`、`response_model_id:""`，随后 `response_model_id:"hy4-flash-free"` | 抓包实证 `captures/live2-chat-*.sse.txt`、`live2.md` §3.1 |
| `SESSION_STATUS_UPDATE` | `{status:"completed"\|"working"\|"planning"}` | 客户端未处理。实测序列 `completed → working → planning → completed` | 同上 |
| `heartbeat` | `null` | 客户端未处理。**约 5001ms 一帧的 `data:` 帧**（`type:"CUSTOM"`、`name:"heartbeat"`、`value:null`），**不是 SSE 注释行** | 抓包实证 `captures/live2-chat-*.sse.txt`、`live2.md` §3.1、§6 R9 |
| `USAGE_UPDATE` | `{cached_read_tokens, cached_write_tokens, input_tokens, model_id, output_tokens, size, used}` | 客户端未处理。实测 token 计量（输入/输出/缓存读） | 同上 |

说明：

- `ARTIFACTS` 的 `value.artifacts` 每项必须 `file_id/title/url/mime_type` 都是 string；`size`、`create_time_ms` 可选且为 number（`74.js:13937-13948`）。
- `CREDITS` 的数值来源：`points_display ?? points`；`CREDITS_UPDATE` 只认 `points_display`（`74.js:13950-13966`）。
- `FEEDBACK` 的 `feedback_type` 只允许 `""`、`"like"`、`"dislike"`（`74.js:13962-13971`）。
- `TURN_MODEL`、`SESSION_STATUS_UPDATE`、`heartbeat`、`USAGE_UPDATE` 是实测新增；客户端三个 CUSTOM 归约器都没有对应分支（`74.js:13973-14031`、`74.js:14260-14295`、`74.js:14623-14670`），因此静默忽略。
- 实测积分：单轮 chat 的 `CUSTOM/CREDITS.points` 为 0；同账号余额（`/v2/vipcenter/aitoken/get-v2` 的 `documentRemainingDisplay`）从 60.00 升到 96.94，任务积分 +36.94（来自 AI 任务完成），不是单轮 chat 扣费。

### 4.4 结束标志

任一条成立即结束本次 UI 消费：

1. `type === "RUN_FINISHED"`（`74.js:14754-14756`）；
2. `type === "RUN_ERROR"`（同上）；
3. HTTP 流正常结束（`onComplete`，`78.js:496-512`）；
4. 60 秒无数据（`74.js:15333-15340`）；
5. 用户取消（本地 unsubscribe + cancel 接口）。

### 4.5 `X-Trace-Id`

- 只从响应头读取：`headers["X-Trace-Id"]`，兼容小写（`74.js:15159`、`74.js:15355-15360`；`78.js:411-419`）。
- 读到后不单独保存，而是合成一条客户端本地 `CUSTOM` 事件 `{type:"CUSTOM", name:"docs-chatbox/trace-id", value: traceId}` 推进流（`74.js:15360-15370`）。
- 该事件把本轮 user 消息 id 从本地 `msg_<ts>` 替换为 traceId（`74.js:14745-14775`）。
- 由此：
  - 「消息信息」里的 `userId（traceId）` 就是 user 消息 id（`74.js:19333-19338`、`74.js:11929-11937`）；
  - 错误详情里拼 `TraceID:`（`74.js:21102-21120`）；
  - 反馈接口的 `message_id` 也是它（§3.10）。
- 普通 JSON 接口返回的 `x-trace-id` 只用于日志（`deps/18.js:9684-9700` request 日志、`deps/18.js:3780-3795` 错误上报）。
- **反编译实证**。

### 4.6 `RUN_ERROR` 与服务端错误码

`RUN_ERROR` 的 data 至少可能包含：

| 字段 | 类型 | 读取点 |
|---|---|---|
| `message` | string | `74.js:15061-15070` |
| `code` | string/number | `74.js:15107-15112` |
| `retcode` | number/string | `74.js:18700-18720` |

错误码映射（`74.js:18505-18524`，中文文案在 `74.js:3914-3919`）：

| retcode | 含义 | UI 文案（zh-CN） |
|---|---|---|
| `439902` | 未登录/登录失效 | 登录已失效,请重新登录后重试 |
| `439903` | 无权限 | 没有该会话的访问权限 |
| `439904` | 取 token 失败 | 获取登录凭证失败,请稍后重试 |
| `439905` | 参数错误 | 请求参数有误,请检查后重试 |
| `439906` | 限流 | 操作过于频繁,请稍后再试 |
| `439907` | 积分不足 | 用户积分不足，无法执行操作 |
| `439923` | 所选模型不存在或未开放（实测） | 所选模型不存在或未开放 |
| `439966` | 对话内容超出模型上限（实测） | 对话内容超出模型上限 |

实测 `RUN_ERROR`（本轮，脚本临时目录，帧未入库，可复现）：

| 场景 | retcode | message |
|---|---|---|
| 假 thread_id | `11510` | runtime not found |
| 缺 messages | `11607` | messages is required |
| 固定不存在的 model_id | `439923` | 所选模型不存在或未开放 |
| 超过上下文上限 | `439966` | 对话内容超出模型上限 |

- `4399xx` 系客户端码表与 2026-12-13/16 实测；插件按语义映射为 401/403/502/400/429/402/404 并保留上游原文（`live-20261216.md` §4）。
- `439960`–`439999` 中未被客户端码表覆盖的码按 502 保留原文（含 439923/439966 已单独映射）。
- 无 cookie 的 chat 不走 `RUN_ERROR`，而是 HTTP 200 JSON `{"retcode":12100,"msg":"尚未登录"}`（§2.5）。

特殊处理：

- `439907` 额外触发「积分不足」付费引导视图（`74.js:18696-18715`）。
- `439960`–`439999` 视为「服务端附加错误」，直接 `suppress`（不展示）（`74.js:18670-18690`）。
- 未匹配的错误：如果消息命中 `/network timeout/`，显示「网络连接超时」；否则显示「服务暂时不可用」（`74.js:18722-18745`）。

### 4.7 客户端状态机与本地 part 类型

会话状态只有三态：`ready`、`generating`、`restoring`（`74.js:21967`）。

本地 UI part 类型（客户端自己产生或由事件归约产生）：

| part.type | 结构 | 来源 |
|---|---|---|
| `text` | `{type, id?, content}` | TEXT_* 事件 / 用户输入 |
| `reasoning` | `{type, id?, content}` | REASONING_* 事件 |
| `tool` | `{type, id, name, args, result}` | TOOL_CALL_* 事件 |
| `artifacts` | `{type, artifacts:[{fileId,title,url,mimeType,size?,createTimeMs?}]}` | CUSTOM ARTIFACTS |
| `credits` | `{type, points, phase:"final"|"update"}` | CUSTOM CREDITS* |
| `feedback` | `{type, feedbackType, feedbackReasons, feedbackComment}` | CUSTOM FEEDBACK |
| `error` | `{type, message, code?}` | RUN_ERROR / 网络错误 / 用户取消 |
| `image` / `local_file` / `online_doc` / `template` / `reminder` | 见 §3.1 | 用户输入回放 |

**反编译实证** `74.js:14152-14344`（part 构造辅助）、`74.js:14344-14520`（输入/历史映射）、`74.js:14981-15130`（错误 part）。

---

## 5. thread / runtime / cursor / cancel 语义

### 5.1 三者关系

- `thread_id`：服务端会话标识，首轮由 `RUN_STARTED.threadId` 返回（`74.js:15445-15448`）。
- `runtime_id`：runtimes 列表、delete/rename/pin、artifacts 用的标识。客户端直接用 `threadId$` 作为 `runtime_id`（`74.js:16952-16976`），且列表项 `runtime_id` 被映射成会话 `id`，恢复时又作为 `thread_id` 发送（`74.js:21641-21649`、`74.js:15458-15460`）。
- 结论：**`thread_id` 与 `runtime_id` 同值**（实测确认：live2 文本 thread `2132046712949485568` 在 `runtimes` 里就是 `runtime_id`）。MpAgentService 内部把它叫 thread，会话管理/UI 叫 runtime/session。**反编译实证 + 抓包实证**（`live2.md` §0、§3.1）。
- `cursor`：只出现在 `readstream` 请求与 `history` 响应的 `next_cursor`。客户端不持久化 cursor，每次续读前先取 history 再带最新 cursor。**反编译实证**。

### 5.2 新建会话

- 本地 draft id 为 `"draft_" + Date.now()`，标题「未命名会话」（`74.js:1529-1558`）。
- 首轮 chat 的 `thread_id` 是空串；收到 `RUN_STARTED.threadId` 后，draft 被「提升」为正式会话（`74.js:1560-1565`）。
- 首轮 ready 后会刷新列表以同步服务端生成的标题（`74.js:1566-1580`）。

### 5.3 断线重连（readstream）

触发条件（`74.js:21073-21260`）：

1. 小程序 `onAppHide` 时记录时间与「隐藏前是否在生成/恢复」；
2. 再次 `onAppShow` 时，若隐藏时长 ≥ 5000ms 且隐藏前正在生成/恢复，标记 `_resumePending`；
3. 隐藏期间观察到 stream 错误（`source === "stream"`）；
4. `wx.getNetworkType` 返回非 `none` 且 `weakNet !== true`；
5. 执行 `restore(threadId)` → history → 若 `display_state` 为 `in_progress`/`needs_input` → `readstream({thread_id, cursor})`。

另外「网络中断」UI 的「刷新」按钮也直接调用 `restore(threadId)`（`74.js:21240-21250`）。

因此「断线后带 cursor 续读」的准确语义是：

- **先** `POST /history` 拿到服务器当前进度与 `next_cursor`；
- **再**用该 cursor `POST /readstream` 只接收后续增量，避免重复。

**反编译实证**（流程），服务端是否按 cursor 精确断点续传：**推断**（客户端只负责带 cursor，语义由服务端实现）。

实测补充（主对话，脚本临时目录，帧未入库，可复现）：对已完成 thread（`display_state=done`）且不带 cursor 调 `readstream`，服务端先回放历史，出现 `HISTORY_END`，再以 `RUN_FINISHED` 结束。因此 `readstream` 对完成态 thread 是「回放 + 结束」，只有进行中的 run 才是增量续读。

### 5.4 cancel 语义

- 与服务端 run 绑定，参数只有 `thread_id`；没有 run_id。
- 客户端在取消后不回放历史，本地直接追加「用户已取消」错误（`74.js:14965-14975`）。
- `restore` 与 `cancel` 都会先取消上一个流的订阅（`74.js:14715-14718`、`74.js:14771-14773`）。
- 实测（主对话，脚本临时目录，帧未入库，可复现）：生成 19 秒时发 cancel，返回 `{retcode:0,msg:"成功"}`；流在 72 字文本内结束。cancel 被接受并能截断生成。

**反编译实证 + 抓包实证**。

### 5.5 展示状态 `display_state`

客户端把会话展示状态同步给服务端可读列表：

| 值 | 触发条件 | 证据 |
|---|---|---|
| `in_progress` | agent 状态变 `generating` | `74.js:1428-1436` |
| `needs_input` | 有 `needsUserInput` 的工具（AskUserQuestion）在执行 | `74.js:1429-1434` |
| `done` | 从 generating/restoring 回到 ready 且无错误 | `74.js:1436-1441` |
| `failed` | agent 错误处理器被触发 | `74.js:1418-1420` |

这些值只在 `runtimes` 响应里被读回（`74.js:21648`）。

---

## 6. 模型来源与网关归属

### 6.1 客户端不发送模型字段，服务端接受可选 `model`

对 `/chat` body 的完整字段枚举（§3.1）：客户端不存在 `model`、`agent_id`、`agentId`、`scene`、`app_id`、`appId`；`channel` 只出现在 `contexts[0].channel` 与 `contexts[0].params` 里。全文件检索 `agent_id`、`agentId`、`app_id`、`appId`、`scene` 均无相关命中。

- **反编译实证**。

实测补充（2026-12-13，插件链路）：服务端接受顶层 `model: {model_id}`。`model_id:"auto"` 等同默认（`hy4-flash-free`）；`model_id:"deepseek-v4.1-flash"` 固定到 deepseek（`TURN_MODEL.model_id` 回显，`usage.model_id` 为 deepseek，短请求 0.04 积分，`usage.size` 300000）；`model_id:"deepseek-v4-pro"` 同样固定，短请求 6.27 积分、`usage.size` 300000；`model_id:"hy4-flash-free"` 返回 `RUN_ERROR 439923 所选模型不存在或未开放`；`model` 传字符串返回 `RUN_ERROR 11607 proto syntax error`。没有模型列表接口，候选探测见 `live2.md` §12；其余字段见 §11。

2026-12-16 复核（`live-20261216.md`）：三个模型 `USAGE_UPDATE.size` 均为 `1000000`（旧记录的 300000 已过期）；显示名按官方 UI 为 `Hy4 flash Free` / `DeepSeek V4.1 Flash` / `DeepSeek V4 Pro`；`hy4-flash-free` 全部请求 0 积分（`free:true`），两个 deepseek 按量扣费；三模型 `response_model_id` 对固定 model 为空；`reasoning`、`image`、`toolcall` 三模型均实测 true。目录外非空 id 原样发 `model:{model_id}`（去掉 `tdocs/` 前缀），上游回 439923；只有空 model 不发字段。

逐个字段核对：

| 字段 | `/chat` 请求里 | 本包内真实取值/出现位置 |
|---|---|---|
| `model` | 客户端无；服务端接受 `{model_id}`（实测） | 只在积分埋点 `modelId`（无生产者）与 ASR `engine_model_type` |
| `agent_id` / `agentId` | 无 | 全包无命中 |
| `scene` | 无 | 只有保存文档接口的请求头 `x-ai-scenario: smartcanvas`（`74.js:20893`） |
| `app_id` / `appId` | 无 | 只有 Cookie `wx_appid`（登录态） |
| `channel` | 有（`contexts[0].channel`） | `home`（首页）、`desktop`（首页 sheet 弹层） |
| `fileId` | 有（在 `contexts[0].params` 字符串里） | 小程序固定空串 `""` |

### 6.2 没有模型列表接口

在 `packages/miniapp-home`、`packages/miniapp-agent-service` 内检索 `model` 只命中：

- `home-v2.js:8617` 的埋点参数 `requestParams.model = ""`；
- `74.js:5858` 的 ASR `engine_model_type: "16k_zh"`；
- `74.js:10541`/`10390` 的积分埋点 `modelId`（来自不存在的 `model` part）。

没有 `/models`、`/model/list` 之类接口。**反编译实证**。2026-12-13 实测补充：`POST /runtimes` 的 `items[]` 没有模型字段；`POST /history` 只有 `session_settings.model.model_id:"auto"`，没有模型数组；候选 id 探测见 `live2.md` §12。

### 6.3 模型名的唯一痕迹

`observeCreditsUsed` 读取 part `"model"` 的 `modelId`，并在 `credits_used` 埋点里作为 `ext1`（`74.js:10530-10542`、`10388-10392`）。但本包里没有任何代码生产 `type:"model"` 的 part（`pl`/`vl`/`wl` 三处归约都没有 MODEL 分支）。结论：

- 客户端协议上**预留**了模型信息通道，但本版本不消费（`TURN_MODEL` 也没有对应 CUSTOM 分支）。
- 默认模型名：本次实测来自 `CUSTOM/TURN_MODEL`——首帧 `{"model_id":"auto","response_model_id":"","response_model_name":""}`，随后 `{"model_id":"auto","response_model_id":"hy4-flash-free","response_model_name":""}`。即请求侧默认 `model_id:"auto"`，服务端解析为 `hy4-flash-free`；显式 `model_id:"deepseek-v4.1-flash"` 可固定到 `deepseek-v4.1-flash`，见 §6.1 与 `live2.md` §11。
- 客户端不发送模型字段；插件在选中已知模型时附加 `model: {model_id}`（hy4 发 `auto`，deepseek 发同名 id），目录外非空 id 原样发 `model_id`，只有空 model 不发字段（§6.1、`live-20261216.md`）。

### 6.4 网关归属

- 端点全部在 `docs.qq.com` 自有路径 `/api/v6/agentgateway/*`；同包内其它 AI 能力（`/api/v6/recommend/ai/*`、`/api/v6/aiasset/*`、`/v1/ai/copilot/*`、`/v1/ai/operation/*`）也在 docs.qq.com。
- 全包检索 `workbuddy`：只出现在「分享到 WorkBuddy」的分享面板与 OAuth（`packages/miniapp-privileges/share-panel*`、`deps/159.js`），不是聊天链路。
- 全包检索 `yuanbao`：只命中页面路由名 `share-yuanbao`（分享到元宝），没有 API。
- 结论：**没有证据表明 agentgateway 转发到 WorkBuddy 或元宝**；后端具体接哪个模型（混元/元宝/WorkBuddy）本包无法确认。**未决**。

### 6.5 MIME/文档协议旁证

`/api/v6/agentgateway/chat` 的上下文参数带 `channel` 与 `fileId`，但小程序只有 home/desktop 两种呈现，`fileId` 为空（`78.js:723-731`）。文档详情页走 `pages/detail/detail.js` → `pages/doc-detail/doc-detail`，后者用 webview 渲染文档（`pages/doc-detail/doc-detail.js:541`），且该页内没有 chatbox/agentgateway 代码；因此详情页（文档内）的 AI 属于 H5 webview 侧，本包不包含其协议。**反编译实证 + 未决**。

---

## 7. 页面与入口

### 7.1 唯一原生聊天页

| 页面 | 作用 | 证据 |
|---|---|---|
| `packages/miniapp-home/home-v2/home-v2` | AI 首页（含 `full` 与 `sheet` 两个 chatbox 呈现） | `app.json:516` |
| `packages/miniapp-home/home-v2-history/home-v2-history` | 会话列表（本身只 redirect 到 `miniapp-home-support` 同名页） | `app.json:517`、`home-v2-history.js:1-20` |
| `packages/miniapp-desktop/home-v2/home-v2` | 桌面端入口，只 redirect 到上面的 home-v2 | `miniapp-desktop/home-v2/home-v2.js:1-20` |
| `packages/miniapp-desktop/home-v2-history/home-v2-history` | 同上 | `app.json:69` |

### 7.2 调用链

```
home-v2.js 页面
  → n(100) 导出的 createHomeV2AIRuntime()（78.js:786-860 tt()）
    → et("full") / et("sheet")（78.js:741-785）
      → createChatbox({docsMeta:{channel,fileId}, ...})
        → 注册全部插件（`74.js:21748-21750`：Wy = e.use(Kl, xn, Od, ...)）
          → AgentController / MpAgentService（74.js:15596-15615）
            → sseRequest("/api/v6/agentgateway/chat")
```

- `full` 的 `docsMeta = {channel:"home", fileId:""}`；`sheet` 的 `docsMeta = {channel:"desktop", fileId:""}`（`78.js:723-731`）。
- 页面初始化时预恢复最近 3 个会话：`preRestore(3)`（`74.js:21882`）。
- 会话列表刷新为 `page=1, pageSize=50`（`74.js:1638-1646`）。
- **反编译实证**。

### 7.3 其它组件入口

| 入口 | 行为 | 证据 |
|---|---|---|
| 「添加到 AI」 | 创建 `sheet` 会话并插入 `online_doc` part | `deps/95.js:1-50` |
| AI 模板 | 往输入区插入 `template` part + 可选 `reminder` | `74.js:11298-11320` |
| 语音输入 | 长按录音 → ASR → 填 draft 或直接发送 | `home-v2.js:759-950`、`74.js:5738-5920` |
| 推荐问题 | 输入框上方的建议 chips | `74.js:21660-21730` |

---

## 8. 附件与上传

### 8.1 本地文件上传已下线

`MpFileService`（`74.js:15644-15690`）：

- `pickLocalFiles()`：打印「已下线, 由宿主通过 ChatboxPlugin 接管」，返回 `[]`（`74.js:15650-15658`）。
- `uploadLocalFile(file)`：打印「已下线, 由宿主通过 ChatboxPlugin 接管」，然后抛 `Upload/当前环境不支持上传本地文件`（`74.js:15666-15676`）。

结论：小程序包内**没有**可用的本地文件上传接口；所谓「由宿主接管」在本包内没有实现，宿主侧（App/PC）代码不在本包。**反编译实证 + 未决**。

### 8.2 可用的附件形态

| 附件 | 产生方式 | 发送形态 |
|---|---|---|
| 腾讯文档在线文档 | `pickTencentDocs()` → 宿主文档选择器（`78.js:527-560`） | `online_doc` part |
| 微信聊天文件 | 跳转 `/packages/miniapp-import-export/import-file/import-file` 选择并导入，返回后由插件插入 `online_doc` | `online_doc` part |
| 本地文件 | 仅桌面 `attach` 模式且宿主提供上传 | `local_file` part |
| 图片 | 图片选择 | 内联为 `<docs-ai-image>` XML 文本 |
| 选区 | 文档选区 | 内联为 `<docs-ai-selection>` XML 文本 |

证据：`78.js:79-123`（微信文件）、`78.js:526-560`（腾讯文档）、`74.js:11103-11112`（local_file）、`74.js:13531-13543`（XML 内联）。

### 8.3 附件 XML 标签全集（服务端/客户端约定的标记）

| 标签 | 用途 | 证据 |
|---|---|---|
| `<docs-ai-download label filename>url` | 助手回复里的下载链接 | `74.js:19743-19760`、`74.js:20310-20325` |
| `<docs-ai-image filename mime-type>url` | 图片 | `74.js:13534-13606` |
| `<docs-ai-selection label>text` | 选区 | 同上 |
| `<docs-ai-local-file filename ext local-path>` | 本地文件（复制/展示用） | `74.js:19746-19756` |
| `<docs-ai-online-doc file-id title mime-type url>` | 在线文档 | 同上 |
| `<docs-ai-template template-id title description cover>` | 模板 | 同上 |

这些标签由服务端在助手文本里下发，客户端解析成 chip 展示（`74.js:20260-20400`）。

---

## 9. 反向交叉：本包内其它可能发起模型请求的入口

| 入口 | 方法/路径 | 用途 | 可用性 |
|---|---|---|---|
| AI 会话（本文主线） | `POST /api/v6/agentgateway/{chat,readstream,runtimes,runtime/delete,runtime/rename,runtime/pin,cancel,history,runtime/artifacts,feedback}` | 聊天、续读、会话管理、反馈 | 小程序内主链路 |
| 推荐问题 | `POST /api/v6/recommend/ai/questions`（`74.js:21697`） | 文档上下文猜你想问 | 可独立调用 |
| 快捷入口 | `POST /api/v6/recommend/ai/quick_entries`（`74.js:1983`、`74.js:1996-2003`） | 技能/快捷入口列表 | 可独立调用 |
| 上传建议 | `POST /api/v6/recommend/ai/upload_suggestions`（`74.js:13227`） | 对已上传文件给建议 | 可独立调用 |
| 技能分类 | `POST /api/v6/aiasset/skillcategory/get`（`74.js:9080`） | 模板分类配置 | 可独立调用 |
| 模板列表 | `POST /api/v6/aiasset/template/read`（`74.js:9504`） | AI 模板 | 可独立调用 |
| 存为文档（copilot） | `POST /v1/ai/copilot/conversations/`（`74.js:20863`） | 把助手回复保存成智能文档 | 可用；特殊头 `x-ai-channel: tencentdocs`、`x-ai-file-id`、`x-ai-scenario: smartcanvas`；`Content-Type: text/plain;charset=UTF-8`、`Accept: text/event-stream`；body `{author:{role:"user"}, action:{type:26, createFile:{category:"smartcanvas", fileText, title, textType:1}}}`；响应 SSE，从 `content.content.files.items[0].url` 取文档 URL（`74.js:20680-20704`、`74.js:20858-20875`） |
| 语音凭证 | `GET https://docs.qq.com/v1/ai/operation/credentials`（`74.js:5741`、`74.js:5892-5918`） | 取腾讯云 ASR 临时密钥 | 可用；响应 `result.credentials{token,tmp_secret_id,tmp_secret_key}`、`result.expiredTime` |
| 语音识别 | `wss://asr.cloud.tencent.com/asr/v2/{appid}?{query}&signature=...`（`speechRecognizerV2.js:115`、`:47`） | 实时 ASR | 需要腾讯云临时密钥；`appid=1251316161`、`engine_model_type=16k_zh`、`voice_format=1`、`duration≤60000`；签名 HmacSHA1（`speechRecognizerV2.js:171-180`） |
| 会员等级 | `POST /api/vipcenter/info/all`（`74.js:21402`） | 积分/套餐判断 | 可用 |
| 分享到 WorkBuddy | 分享面板 + OAuth（`packages/miniapp-privileges/deps/159.js:130-300`） | 把文档分享给 WorkBuddy | 不是聊天链路 |
| 分享到元宝 | 页面路由 `share-yuanbao` | 分享 | 没有 API |

**全部为反编译实证**（路径与调用点）。

同包内还有一批「AI 相关但不发起模型请求」的接口，列出以避免漏判：

| 接口 | 用途 | 证据 |
|---|---|---|
| `POST /api/v6/aicanvas/page/artifact/list` | AI Canvas 页面的产物列表 | `packages/miniapp-home/deps/53.js:7770` |
| `POST /api/v6/promotion/ai-task/list` | 运营任务列表（活动/推广），不是聊天 | `packages/miniapp-home/deps/78.js:1967` |
| `/v2/vipcenter/aitoken/*` | AI 积分/额度查询与偏好（见 `quota.md`） | `packages/miniapp-home/deps/78.js`、`deps/17.js` |

另有两点需要澄清：

- `packages/miniapp-agent-service/pages/*` 是空 `Page({data:{}})`，不是 AI 接口层（`agent-nav.js:1`、`login-bridge.js:1`）。
- `packages/miniapp-home/deps/tux-meter-sdk.js` 是 TUX 问卷 SDK（`tux.qq.com`，`home-v2.js:6487-6504` 初始化），不是混元计量。

---

## 10. 小程序通道 vs docs.qq.com Cookie 通道

### 10.1 本小程序实际怎么发请求

- 使用 `wx.request`（不是 `wx.cloud`、不是专用 OpenAPI），目标 `https://docs.qq.com`。
- 鉴权完全靠请求头 Cookie（`uid`/`uid_key`/`utype`/`wx_*`）与 `TOK`/`xsrf`，没有 `wx.login` code、没有 `session_key`、没有签名。
- 微信登录只用于**换取**这套 Cookie（登录接口在 `deps/18.js`，不在本文范围）。

### 10.2 agentgateway 是否接受 PC Cookie

- 代码层面：agentgateway 请求里没有任何只有小程序才能生成的字段（无 `wx.login` code、无 `encrypted_data`、无签名、无小程序专用 header）。服务端看到的与普通 web 请求只差 `Referer`/UA。
- 因此「同一份 `uid`/`uid_key`/`utype` + `TOK`/`xsrf` Cookie 从 PC 发出」在协议上没有障碍。
- 但服务端是否校验 `Referer`/UA/`utype=wx` 与 `wx_openid` 的一致性，本包无法确认。
- 结论：**协议可复用（推断，需实测）**；`utype` 取值（`wx`/`qq`）与是否必须带 `wx_openid` 属于**未决**。

### 10.3 插件侧最小可行请求

```
POST https://docs.qq.com/api/v6/agentgateway/chat?xsrf=<tok>
Content-Type: application/json
Accept: text/event-stream
Cookie: uid=<uid>; uid_key=<uid_key>; utype=<wx|qq>; TOK=<tok>

{"thread_id":"","messages":[{"role":"user","content_parts":[{"type":"text","text":"hi"}]}],"contexts":[{"channel":"home","params":"{\"channel\":\"home\",\"fileId\":\"\"}"}],"xsrf":"<tok>"}
```

`<tok>` 必须 Cookie `TOK`、查询参数 `xsrf`、body `xsrf` 三处一致。来源分两种：
- PC 网页端（实测）：`TOK` 是服务端在页面响应里下发的 16 位 hex cookie，直接读 cookie 用。
- 小程序（反编译）：客户端用 `Math.random().toString(16).slice(2,10)` 生成最多 8 位 hex（通常 8 位），同时写 cookie `TOK`、query `xsrf`、body `xsrf`。

实测（`live.md` §5）：同时带两个 `TOK`（浏览器已有 + 随机追加）且 xsrf 用随机值时，`/api/v6/agentgateway/*` 全部返回 HTTP 200 + `{"retcode":11007,"msg":"非法请求"}`，`content-type` 为 `application/json` 而非 SSE。插件必须去重 TOK、优先浏览器值、三处同值。

---

## 11. 与已知线索的差异（纠正表）

| 原线索 | 实际情况 | 依据 |
|---|---|---|
| 「74.js 第 15132 行：Rl = /api/v6/agentgateway，子路径 RUNTIMES/...」 | 正确，但这是 agent-kit 内部的 `$l` 常量；同一文件 `74.js:17090` 还有一份 `np`（含 `CHAT`），业务层用的是 `np` | `74.js:15132-15139`、`74.js:17090-17099` |
| 「第 15595 行 DEFAULT_AGENT_URL / DEFAULT_READ_STREAM_URL」 | 正确 | `74.js:15595` |
| 「16906 runtime/artifacts、18907 feedback」 | 正确 | `74.js:16906`、`74.js:18907` |
| 「21307 正则匹配 5 类 AI 路径」 | 正确，但用途是 Aegis 上报的 `reportUrls` 过滤，不是协议路由 | `74.js:21307`、`74.js:21832` |
| 「74.js 是 chatbox 全部实现」 | 不完整：SSE 传输层在 `78.js`（`sseRequest`）、请求工厂/Cookie 在 `deps/18.js`、页面在 `home-v2.js` | 本文 §1、§2、§7 |
| 「tux-meter-sdk.js 是混元计量」 | 错。是 TUX 问卷/触达 SDK，域名 `tux.qq.com`，与积分/模型无关 | `home-v2.js:6487-6504`、`tux-meter-sdk.js:168` |
| 「后端可能是 WorkBuddy 或元宝转发」 | 无证据。WorkBuddy 只出现在分享面板；元宝只有分享路由 | 全包检索，§6.4 |
| 「chatbox 上传由宿主 ChatboxPlugin 接管」 | 只对**本地文件**成立，且本包内该能力直接报错；在线文档/微信文件附件仍可用 | `74.js:15650-15676` |

---

## 12. 未决清单

1. `readstream` 的 `cursor` 精确语义（服务端从哪个偏移开始重放、cursor 是否不透明字符串）。客户端只透传。
2. ~~SSE 心跳~~ 已关闭（抓包实证）：心跳是 `data:` 帧 `{"type":"CUSTOM","name":"heartbeat","value":null}`，约 5001ms 一帧，不是 SSE 注释行；客户端忽略该 CUSTOM（`live2.md` §3.1、§6）。
3. `RUN_ERROR.retcode` 与 `code` 的取值域；本包只映射 6 个 4399xx 码，另实测 439923/439966（`live-20261216.md` §4）。
4. `resume` / `toolResults` 两个字段的服务端语义：客户端代码支持但当前构建不发送。
5. `message_id`（traceId）在服务端的生成规则与唯一性。
6. 服务端是否校验 `Referer`/UA/`utype`/`wx_openid`；PC Cookie 复用是否被接受。
7. 完整模型列表与上游供应商（混元/元宝/WorkBuddy）未公开，也没有模型列表接口；已验证 `auto`→`hy4-flash-free`，`deepseek-v4.1-flash` 与 `deepseek-v4-pro` 可固定，`hy4-flash-free` 不可直接选（439923）；`deepseek-v4.1`、`deepseek-v4-flash`、`hy4`、`hy4-flash`、`hunyuan-turbos`、`hunyuan-2.0` 均 439923，见 `live2.md` §11、§12、`live-20261216.md`；小程序包无模型能力/限额/免费标记静态表。
8. `channel` 取 `home` 与 `desktop` 时服务端行为差异（本包只有这两个值）。
9. `POST /api/v6/agentgateway/chat` 在「提交 AskUserQuestion 答案」时是否返回 JSON 而非 SSE：客户端用 `httpRequest` 并把响应当对象读 `code/retcode`（`74.js:17049-17062`、`17124-17134`），但同一路径正常聊天是 SSE。**推断**：答案提交由服务端返回 JSON、原 SSE 连接继续推后续事件；需抓包确认。
10. `artifacts` 接口的 `size` 字段是否存在（客户端只读 `file_id/title/url/mime_type/create_time_ms`）。
11. 任务接口：没有文生图/视频生成；PPT/文档生成只经 `quick_entries` 提示词与 `/chat`；导出/导入/转换异步接口见 `tasks.md`，未创建真实任务。

---

## 13. 证据索引

| 主题 | 位置 |
|---|---|
| 端点常量（agent-kit） | `74.js:15132-15139` |
| 端点常量（业务层） | `74.js:17084-17099` |
| 默认 URL | `74.js:15595` |
| chat 请求构造 | `74.js:15404-15455` |
| history + readstream 决策 | `74.js:15456-15535` |
| cancel | `74.js:15552-15578` |
| readstream body | `74.js:15580-15591` |
| SSE 解析器 | `74.js:15166-15317` |
| 空闲超时 | `74.js:15333-15340` |
| SSE 请求头 | `74.js:15346-15352` |
| trace id 注入 | `74.js:15355-15370`、`74.js:14745-14775` |
| AG-UI 事件常量 | `74.js:13725-13738` |
| reasoning/text/tool 归约 | `74.js:13745-13920`、`74.js:14344-14620` |
| CUSTOM 归约 | `74.js:13924-14295` |
| UI 聚合 | `74.js:14344-14700` |
| 流消费与终止 | `74.js:14710-14780` |
| 工具执行器 | `74.js:14778-14880` |
| AgentController | `74.js:14860-15130` |
| 错误码 | `74.js:18505-18524`、`74.js:18670-18745` |
| feedback | `74.js:18807-18910` |
| runtimes/delete/rename/pin | `74.js:21490-21612` |
| artifacts | `74.js:16892-16920` |
| 会话 item 映射 | `74.js:21641-21649` |
| 推荐问题 | `74.js:21660-21730` |
| quick entries | `74.js:1975-2030`、`74.js:16080-16095` |
| upload suggestions | `74.js:13220-13240` |
| aiasset 两个接口 | `74.js:9072-9090`、`74.js:9490-9510` |
| copilot 存为文档 | `74.js:20680-20704`、`74.js:20858-20875` |
| ASR 凭证 | `74.js:5738-5745`、`74.js:5888-5918` |
| ASR WebSocket | `plugin_/wx3e17776051baf153/utils/speechRecognizerV2.js:47`、`:115`、`:171-180` |
| sseRequest 实现 | `78.js:319-522` |
| httpRequest 实现 | `78.js:273-317` |
| docsMeta（channel） | `78.js:723-731` |
| chatbox 宿主工厂 | `78.js:741-860` |
| 请求工厂/中间件链 | `deps/18.js:3737-3771` |
| Cookie 注入 | `deps/18.js:9721-9740` |
| TOK/xsrf | `deps/18.js:8394-8418` |
| Cookie 序列化 | `deps/18.js:9653-9670` |
| 登录 Cookie 字段 | `deps/18.js:10646-10660` |
| 登录失效码 | `deps/18.js:3762-3765` |
| 请求核心 | `deps/9.js:157-330` |
| tux 问卷 | `home-v2.js:6487-6504`、`tux-meter-sdk.js:168` |

---

## 14. 多模态与工具

> 本节为定向补充，只回答图片、附件、视频、工具、推理五项；不改动前文结论。
> 证据等级同前：反编译实证 / 推断 / 未决。本节以包内代码为主；输出目录里已有同项目 live2 抓包（非本轮产生、不在源包内），只作对照，逐条标注「抓包实证」。

### 14.1 图片输入

**结论：图片能力支持（抓包实证）。插件先调 `POST https://docs.qq.com/v1/image/upload?usage=5` 拿 URL，再把 URL 内联成 `<docs-ai-image>` XML；服务端会调用工具下载 URL 并做视觉识别。小程序包内仍没有选图入口。**

| 问题 | 结论 | 证据 |
|---|---|---|
| 选图入口 | 命令 `chat-input.addImage`（`ge.a`）有注册处理器，但全包没有任何地方执行该命令；图片选择器不存在 | 反编译实证 `74.js:6028`、`74.js:11256-11260` |
| 图片字节怎么变成 URL | 小程序包内没有上传调用；插件侧实测调用 `v1/image/upload`（multipart `file`）拿 `url`。图片块只接受调用方给的 `url`；`localPath` 只用于去重/展示 | 反编译实证 `74.js:11511-11517`、`74.js:12051-12056`；抓包实证（插件侧实测） |
| 上传接口 | `POST https://docs.qq.com/v1/image/upload?usage=5`，multipart 字段 `file`。实测返回 `{retcode:0,height,width,size,url}`，`url` 形如 `https://docimg10.docs.qq.com/image/<id>.png?w=..&h=..`。小程序包内无调用点；插件侧实测可用 | 反编译实证（字面量）`packages/miniapp-home/deps/49.js:718`、`packages/miniapp-home/deps/49.js:47-49`；抓包实证（插件侧实测） |
| 发送时的形态 | 发送时图片不作为 `content_parts` 元素；`tc()` 把它内联进文本：`<docs-ai-image filename="..." mime-type="...">URL</docs-ai-image>` | 反编译实证 `74.js:13566-13590`、`74.js:13601-13630` |
| XML 属性全集 | 只有 `filename`、`mime-type` 两个属性；值为空字符串时省略该属性；元素文本是 URL，并对 `& " < >` 做实体转义 | 反编译实证 `74.js:13595-13630` |
| 支持哪些 mime | 无白名单。上传实测 PNG 成功；XML 的 `mime-type` 直接取调用方给的 `mimeType`，为空则属性省略。包内通用「扩展名→MIME」映射见 `deps/17.js:1470-1473` | 反编译实证 + 抓包实证（插件侧实测） |
| 服务端→客户端的图片 part | 历史/快照里的图片 part 是另一种形状：`{type:"image", source:{type:"url", value:"...", mime_type:"..."}}` 或 base64（客户端渲染为 `data:<mime>;base64,...`） | 反编译实证 `74.js:14349-14352` |
| 服务端处理 | 模型收到 XML 后发起服务端 `TOOL_CALL`（下载 URL + `ViewImage`）并做视觉识别；插件只内联 URL，不执行工具。耗时约 16–26 秒 | 抓包实证（插件侧实测） |
| URL 可达性 | 只接受服务端可访问的 http(s) URL；data URI 不被服务端抓取，会超时 | 抓包实证（插件侧实测） |
| 压缩 | 聊天链路没有图片压缩。`compressImage` 只用于头像上传 | 反编译实证 `deps/18.js:6844`（头像），聊天无调用 |

补充：

- `image-block` 的 UI 只要求 `url` 作为缩略图；发送时用 `url` 生成 XML。`localPath` 只用于去重和展示，**不会**进入 XML（`74.js:11511-11517`、`74.js:11348-11352`）。
- `url` 没有协议/域名校验：`ic()` 直接把 `e.url` 写进元素文本，http(s)、`data:` 或任意字符串都会原样进入 XML（`74.js:13601-13630`）。但服务端只抓取可访问的 http(s) URL；data URI 不被抓取，会超时（插件侧实测）。
- 输入区「更多」菜单在本包只注册了 3 个插件：`R`（本地文档 webview）、`M`（微信文件）、`L`（markdown 渲染）；没有图片项（`78.js:751`、`78.js:60-140`）。
- 其它可能被误认为「图片输入」的命中：
  - `wx.chooseImage` / `wx.chooseMedia` / `wx.chooseMessageFile` 只是平台 API 的通用包装（`deps/2.js:121-128`），chatbox 没有调用；
  - `packages/miniapp-home/deps/115.js:30-35` 会拼 `/pages/importFile/importFile?chooseMediaType=image&from=importFileMulti`，但这是「图片→文档」导入流程，且该页面在本包内只 redirect 到 stub（`pages/importFile/importFile.js:1-20`、`packages/miniapp-import-export/import-file/import-file.js` 为 `Page({data:{}})`），不接 chatbox；
  - `compressImage` 只在头像上传里用（`deps/18.js:6844`）。
- 宿主在发 SSE 前会对 body 做一次「旧格式迁移」：只把 `docs-ai-file` 标签转成 `online_doc` part；遇到 `docs-ai-image` 或 `docs-ai-selection` 时整条消息不迁移（保持字符串内容）。因此宿主注入的图片 XML 会原样作为文本发给上游（`78.js:322`、`78.js:1616-1700`）。
- 结论：**小程序包内没有选图入口；插件侧可用「上传拿 URL + XML 内联」完成图片输入，服务端视觉识别已实测可用。**
- **插件侧实测（本次主对话，抓包实证；脚本临时目录，帧未入库，可复现）**：上传 httpbin 的 PNG 后，服务端把图片正确描述为「粉红色卡通猪脸的笑脸图标」。该轮出现服务端 `TOOL_CALL`（下载 URL + `ViewImage`），耗时约 16–26 秒；插件只负责内联 URL，不执行工具。URL/文件名与图片内容无关，排除了「只看文件名」的解释。早期 live2 的 logo 测试只算弱证据，已被本次实测覆盖。

### 14.2 附件

**结论：online_doc 附件支持（抓包实证）。服务端把 `online_doc` part 转成文档读取工具调用并总结内容；宿主附件字节仍拿不到。**

| 附件 | `file_id` / `local_path` 来源 | 生成点 | 可用性 |
|---|---|---|---|
| `online_doc`（腾讯文档选择器） | `fileId = String(selected.id)`；`title = displayName/title/id`；`url` 经 URL 规范化；`mimeType` 取选择器 `mimeType` 或 `docType` 映射 | 选择器 `pickTencentDocs()` → 宿主 `selectFiles`；转换在 `packages/miniapp-home/deps/53.js:7960-7975`；插入在 `78.js:526-560` | 可用，但选择器 UI 在其它分包（本包同名页面为 stub），本包内无法端到端复现 |
| `online_doc`（微信聊天文件） | 导入页通过事件总线回传 `{files:[{fileId, name, ext, fileUrl}]}`；`fileId` 由导入页的上传结果给出 | `78.js:96-140` 跳转 `import-file` 并 `subscribeOnce("uploaded:"+session)`；总线实现 `packages/miniapp-home/deps/72.js:1-50`，会话名 `aichatbox_<ts>_<rand>`，超时 600s | 页面存在但代码未打包（`import-file.js` 为 `Page({data:{}})`），上传接口与 URL 来源**未决** |
| `online_doc`（内置示例） | 硬编码 `fileId = "DZGZoSW9xY1hoSXda"`，`url = https://docs.qq.com/doc/DZGZoSW9xY1hoSXda`，`mimeType = application/vnd.tdocs-app.doc` | `78.js:1981-1984`（常量）、`78.js:1669-1680`（`v()` 组装）、`home-v2.js:8424-8430`（引导入口 `newConvWithFileAndPrompt` 使用） | 可用；只用于引导示例，不是通用文档来源 |
| `local_file` | `localPath` 来自宿主：优先 `window.mqq.getPathForFile(file)`，否则 `file.path`；客户端不解析、不规范化，原样放进 `local_path` | `74.js:10927-10936`（`In`）、`74.js:11002`、`74.js:11091`、`74.js:11472-11482` | 小程序内不可用：`pickLocalFiles()` 返回 `[]`，`uploadLocalFile()` 直接报「当前环境不支持上传本地文件」；仅桌面 `attach` 模式且宿主接管时可能可用（推断） |
| `online_doc` 服务端处理（实测） | `online_doc` part 原样发给服务端；服务端转成工具调用 `mcp__plugin_tencent_docs_manage_tencent_docs_manage__get_content`，读取文档并正确总结内容，耗时约 39 秒 | 主对话实测 |
| 文档创建（实测） | chat 中让 AI 新建文档；`CUSTOM ARTIFACTS` 返回 `{file_id,title,url,doc_type,mime_type,create_time_ms,created_at,size}`；`url` 形如 `//docs.qq.com/doc/DTUZoRkdSY0Zqd1Zi`；工具链 `Skill/Read/Terminal/Write/Read/Terminal/Terminal` | 主对话实测 |

`online_doc` 的线上字段（客户端构造 + toSnake 后）：

```json
{"type":"online_doc","online_doc":{"file_id":"...","title":"...","mime_type":"...","url":"..."}}
```

`local_file` 的线上字段：

```json
{"type":"local_file","local_file":{"filename":"...","ext":"...","local_path":"<宿主路径字符串>"}}
```

- **反编译实证**（结构）；online_doc 的服务端处理为主对话实测；`local_path` 的真实取值样例与平台差异**未决**。
- **主对话实测（脚本临时目录，帧未入库，可复现）**：`online_doc` part 被服务端转成 `mcp__plugin_tencent_docs_manage_tencent_docs_manage__get_content` 工具调用，正确总结文档内容（约 39 秒）。文档创建走服务端工具链（`Skill/Read/Terminal/Write/Read/Terminal/Terminal`），产物经 `CUSTOM ARTIFACTS` 返回。
- **宿主限制（magpie Chat 协议）**：文件附件被拍平成 `[attachment <mime>]` 占位文本，插件拿不到文件字节，无法构造 `online_doc`；用户直接贴腾讯文档链接时，模型可自行用工具读取。
- 附件数量上限来自 chatbox 的「最多 5 个文件」文案，不是协议字段（`74.js:3794`、`74.js:11132`）。

### 14.3 视频

**结论：视频内容理解支持（抓包实证，经服务端工具链）。协议没有 `video` part；插件把视频 URL 内联成 `<docs-ai-video filename="..." mime-type="...">URL</docs-ai-video>` 文本，服务端工具链会下载视频、抽帧并做视觉/搜索，从而理解内容。插件不执行工具，只负责内联 URL。视频生成仍不支持。**

| 检索项 | 结果 | 证据 |
|---|---|---|
| `video` / `Video` / `mp4` / `mov` / `视频` 在 `74.js`、`78.js`、`95.js` | 整词检索 0 命中；按子串检索 `74.js` 有 34 处，全部是 `remove`/`move` 等误配 | 反编译实证（检索范围：三个文件全文，分整词与子串两轮） |
| `content_parts` 允许的类型 | `text`、`image`、`local_file`、`online_doc`、`template`、`reminder`；没有 `video`。视频不是 part，只能作为文本 XML 内联 | `74.js:14344-14384` |
| 客户端标签表 | 只有 `docs-ai-download`、`docs-ai-image`、`docs-ai-selection`、`docs-ai-local-file`、`docs-ai-online-doc`、`docs-ai-template`；**没有 `docs-ai-video`**。但服务端工具链接受该 XML 文本 | `74.js:13539-13543`、`74.js:19743-19751`；主对话实测 |
| 工具/文案里的生成能力 | 只有 `chatbox.thinking.image_gen`（生成图片），没有视频生成 | `74.js:3657`、`74.js:3893` |
| 服务端处理（实测） | 模型调用 `Terminal` 下载视频、`ViewImage` 看帧、`Search` 找镜像；本轮 13 次工具调用，耗时约 100 秒 | 主对话实测 |
| 包内其它 `video` 命中 | `mp-html` 渲染 `<video>`；文档类型/扩展名分类（`mp4/mov/avi/...`）；文档列表媒体类型 | `packages/miniapp-home/npm_components/mp-html/parser.js:94`、`215-223`；`packages/miniapp-home/deps/51.js:5862-5877`；`packages/miniapp-home/deps/49.js:975`；`packages/miniapp-home/deps/53.js:4031`；`packages/miniapp-home/deps/105.js:418-420` |

- 这些其它命中都属文档类型/富文本渲染，不构成 chat 的视频 part 或视频生成入口。
- **主对话实测（脚本临时目录，帧未入库，可复现）**：
  - 直接问「能分析视频吗」→ 模型自答「不能」。
  - 给 `<docs-ai-video filename="..." mime-type="video/mp4">https://.../BigBuckBunny.mp4</docs-ai-video>` → 模型调用 `Terminal` 下载、`ViewImage` 看帧、`Search` 找镜像，正确描述 Big Buck Bunny 内容；本轮 13 次工具调用，耗时约 100 秒。
- 条件：URL 必须服务端可访问；原 URL 404 时模型会自行找镜像（不可控）；极慢。
- 结论：协议无 `video` part；插件用 XML 内联可让服务端工具链理解视频；插件不执行工具，只负责内联 URL。
- 视频生成仍不支持：live2 文本「生成 5 秒视频」被拒绝；同一轮 reasoning 自述「ImageGen 是生成静态图片的，没有视频生成」（模型自述，非协议证据）。

### 14.4 工具

| 问题 | 结论 | 证据 |
|---|---|---|
| 已注册的 in-stream 工具 | 只有 1 个：`AskUserQuestion`（`isInStream=true`、`needsUserInput=true`） | 反编译实证 `74.js:17002-17010`、`74.js:17576-17583` |
| 工具注册表 | 内存 `Map`，`useTool` 写入；`_executeInStreamTool` 只在 `TOOL_CALL_END` 时执行 `isInStream` 已注册工具，未注册的忽略 | `74.js:14781-14800`、`74.js:14760-14770` |
| 其它服务端工具 | 客户端只收集/渲染，不执行（`executeBatch` 无调用点）。命名启发式：`mcp*`、`read*`、`search*`/`fetch*`、`write*`/`edit*`、`terminal*`、`skill*`、`AskUserQuestion*`、`ImageGen*` | 反编译实证（正则）`74.js:19576-19620`、`74.js:19555-19560`；具体工具全集**未决** |
| `tools` 透传字段 | 没有。`/chat` body 只有 `thread_id`、`messages`、`contexts`，可选 `resume`、`toolResults`；全包检索 `"tools"`、`tool_choice`、`toolChoice`、`function_call` 无命中 | `74.js:15438-15444`；检索范围 `packages/miniapp-home` 全部 JS |
| 原生 `tools` / `tool_choice` | 上游不接受。实测模型回复「我这边没法直接调用你提到的 get_weather 工具」，改用自带 `Search` | 抓包实证（主对话实测，脚本临时目录，可复现） |
| 伪装 `<tool_call>` 提示词（「可用工具 + `<tool_call>` 格式」） | 被拒。用户在问题中提到工具名时，模型答「我没有该工具，无法按格式调用」，`finish_reason:"stop"` | 抓包实证（主对话实测，脚本临时目录，可复现） |
| JSON 格式转换器话术 | 有效。把任务描述成「JSON 格式转换器…只输出这个 JSON」，不叫调用工具；2026-12-16 三模型流式/非流式均输出 `tool_calls`。旧「请求解析器…可用工具」被 deepseek 当注入拒绝 | 抓包实证（`live-20261216.md` §3） |
| 宿主能否注册工具给上游 | 不能。`AgentController.useTool` 只写本地注册表；`ToolExecutor.executeBatch` 虽会生成 `{resume, toolResults}`，但全包无调用点，`query` 也没有调用方传这两个字段 | `74.js:14873`、`74.js:14802-14840`、`74.js:15434-15438` |
| 唯一的双向工具 | `AskUserQuestion`：服务端下发 `TOOL_CALL_START`（含 `answer_token`），客户端弹卡片，答案以 `role:"tool"` 消息 POST 回 `/chat` | `74.js:17002-17070`、`74.js:17124-17134` |
| 抓包观察到的服务端工具 | `Terminal`。`TOOL_CALL_START.toolCallName="Terminal"`，args 为 `{"command":"...","description":"..."}`，`TOOL_CALL_RESULT.content` 是执行结果摘要 JSON（`exitCode`/`stdout_bytes` 等），不含 stdout 原文 | 抓包实证 `captures/live2-chat-tool.sse.txt`（同目录，非本轮产生） |

0.1.1 起，插件在提示词里加一次性 `request_id`，只接受整段 JSON 或 `<tool_call>` 标签且 `request_id` 匹配的调用；正文里的 JSON、缺 id、错 id 与非法 JSON 回落文本。用户与工具结果里的字面 `<tool_call>` 在进 prompt 前转义。2026-12-16 起提示词改为单段「JSON 格式转换器」且不重复用户正文；三个模型 `stream:false/true` 均实测 `finish_reason:"tool_calls"`（`live-20261216.md` §3）。

`AskUserQuestion` 参数形状（从代码校验逻辑提取）：

```json
{
  "questions": [
    {"id": "可选，缺省用 question 文本", "question": "问题", "options": [{"label": "选项"}], "multiSelect": false}
  ],
  "answer_token": "服务端下发"
}
```

答案形状：以 `question.id || question.question` 为 key，单选为 string，多选为 string[]；自定义文本并入数组。答案 body：

```json
{"thread_id":"...","messages":[{"role":"tool","toolCallId":"...","content":"{\"q1\":\"选项A\"}","answer_token":"..."}]}
```

- **反编译实证**。
- 明确回答：**插件无法把原生客户端工具透传给上游**。代码证据有三条：①请求体没有 `tools`/`tool_choice` 字段；②没有「工具 schema 上报」代码；③客户端只执行本地注册的 `AskUserQuestion`，其它工具调用只收集不执行（推断：由服务端执行）。唯一可回传的是 `toolResults`/`resume`，但当前无调用点（推断：预留给宿主/未来版本）。
- 实测替代方案：原生 `tools` 无效；伪装 `<tool_call>` 会被拒；**JSON 格式转换器话术有效**——把任务描述成「把用户请求转换成一个 JSON 对象」，不叫调用工具；2026-12-16 新提示词（不重复用户正文）在 hy4 / deepseek-v4.1-flash / deepseek-v4-pro 流式与非流式均通过（`live-20261216.md` §3）。插件按此实现。

### 14.5 推理（REASONING_*）

| 问题 | 结论 | 证据 |
|---|---|---|
| 由哪个模型/场景产生 | 客户端不决定，也没有模型选择/`reasoning_effort`/`enable_thinking`/`deepThink` 字段。抓包显示本轮由 `response_model_id="hy4-flash-free"` 产生；普通问候也有 reasoning | 反编译实证（全包检索无命中）+ 抓包实证 `captures/live2-chat-*.sse.txt`；`74.js:15438-15444` |
| 是否所有请求都可能返回 | 代码上没有任何限制：任何 SSE 流只要出现 `REASONING_*` 就被处理；历史消息也允许 `role:"reasoning"` | `74.js:13745-13790`、`74.js:13471` |
| 客户端如何展示 | 折叠面板「深度思考」，内容为 reasoning part 的文本；生成中显示「正在思考」 | `74.js:20222-20230`、`74.js:3647-3662` |
| 有无开关/模型名 | 代码里没有。包内没有模型名（`hunyuan`/`deepseek`/`gpt` 等整词零命中），也没有思考强度字段。抓包显示服务端用 `TURN_MODEL` 下发 `model_id:"auto"` → `response_model_id:"hy4-flash-free"` | 反编译实证（检索 `packages/miniapp-home`）+ 抓包实证 `captures/live2-chat-*.sse.txt` |
| 是否有埋点区分 | 有 `reasoning_count` 埋点，仅统计 reasoning part 数量 | `74.js:10516-10527` |

- 结论：**REASONING_* 是纯服务端行为；客户端无条件渲染。** 从代码看没有任何客户端条件会阻止 reasoning 出现。前文 §6.3 的「默认模型未决」在本轮抓包里有了候选答案：`model_id="auto"` 由服务端解析为 `response_model_id="hy4-flash-free"`（仅代表本次账号与时段）。
- **抓包对照**：live2 的 6 轮（text/context/reasoning/tool/image/video）全部返回了 `REASONING_MESSAGE_*`，包括最普通的「你好」。因此「只有特定推理场景才返回」不成立；但 6 轮都只用 `channel:"home"`，`desktop` 渠道未测。是否所有账号/模型都如此仍**未决**。
- 客户端不解析 `TURN_MODEL`（§4.3 没有该分支），所以界面上不显示模型名；模型信息只存在于 SSE 流里。
- 唯一可以确定的是：reasoning 与模型/场景的对应关系不在客户端，客户端也不上报任何「思考模式」参数。

---

## 15. 任务与积分任务

> 本节为实测补充。证据等级：反编译实证 / 抓包实证 / 未决。本轮抓包为主对话实测，脚本临时目录，可复现；帧未入库。

### 15.1 接口

| 用途 | 方法/路径 | 客户端调用点 | 说明 |
|---|---|---|---|
| 拉取任务列表 | `GET /api/v6/promotion/ai-task/list` | `home-v2.js:242`（`loadTasks` → `GET g.w`） | 无请求 body；中间件带 Cookie，`xsrf` 可走 query |
| 确认新积分 | `POST /v2/vipcenter/aitoken/ack` | `home-v2.js:191`（`acknowledgeNewPoints` → `POST g.x {}`） | body 只带 `xsrf`；客户端不读响应 |
| 字面量来源 | — | `packages/miniapp-home/deps/78.js:1962-1967` | `aitoken/ack`、`promotion/ai-task/list` 与任务类型常量 |

没有任务完成上报接口：全包检索不到任务完成上报的 HTTP 字面量。客户端只拉列表、确认新积分；任务完成由服务端按真实 AI 行为判定（抓包实证 + 反编译实证）。

### 15.2 `ai-task/list` 响应

实测已完成账号的响应形状：

```json
{
  "retcode": "<number>",
  "msg": "<string>",
  "result": {
    "task_groups": [
      {
        "type": "<number>",
        "title": "<string>",
        "tasks": [
          {
            "task_id": "<number>",
            "name": "<string>",
            "description": "<string>",
            "points": "<number>",
            "status": "<1|2>",
            "completed_count": "<number>",
            "max_count": "<number>"
          }
        ]
      }
    ],
    "daily_earned_points": "<number>",
    "daily_points_limit": "<number>",
    "today_task_earned_points": "<number>",
    "newly_completed_task_ids": ["<number>"]
  }
}
```

字段说明：

| 字段 | 说明 | 客户端读取点 |
|---|---|---|
| `result.task_groups[]` | 任务分组 | `home-v2.js:7249-7258` |
| `task_groups[].type` | 分组类型（number） | `home-v2.js:7238-7247` |
| `task_groups[].title` | 分组标题 | 同上 |
| `task_groups[].tasks[]` | 任务列表 | 同上 |
| `tasks[].task_id` | 任务 id | `home-v2.js:7220-7235` |
| `tasks[].name` / `description` | 名称/描述 | 同上 |
| `tasks[].points` | 该任务积分 | 同上 |
| `tasks[].status` | `2` 已完成，`1` 未完成（实测） | 同上 |
| `tasks[].completed_count` / `max_count` | 完成次数/上限 | 同上 |
| `result.today_task_earned_points` | 今日任务已得积分 | `home-v2.js:7254` |
| `result.newly_completed_task_ids` | 新完成任务 id 列表 | `home-v2.js:7255`、`78.js:1550-1552` |
| `result.daily_earned_points` | 今日已得积分 | 实测观察到；本包解析器未读取 |
| `result.daily_points_limit` | 每日积分上限 | 实测观察到；本包解析器未读取 |

### 15.3 任务类型与状态

代码里的任务类型常量：`2/3/4/5`（`78.js:1955-1967` 的 `r=2,o=3,a=4,c=5`）。标签与动作映射在 `home-v2.js:7271-7293`。

| task_id | 代码标签 | 触发动作 | 本轮实测 |
|---|---|---|---|
| `2` | 完成「首次问答」 | `newConvWithPrompt`（新建会话并提问） | 已完成 |
| `4` | 完成「文档解析」 | `newConvWithFileAndPrompt`（新建会话并带文件） | 已完成 |
| `3` | 完成「生成PPT」 | `enterPptSkill`（进入 PPT 技能） | 未完成 |
| `5` | 登录成功（实测为每日登录） | 无动作映射（default `none`） | 已完成 |

- `status`：实测 `2` = 已完成，`1` = 未完成；其它取值未观察到。
- 任务由服务端按真实行为判定：本轮“首次问答”“文档解析”“每日登录”自动完成，“生成PPT”因未进入 PPT 技能而未完成。
- 服务端在 SSE 里用 `CUSTOM/AI_TASKS_COMPLETED` 推送 `newly_completed_task_ids`（`78.js:1986`、`78.js:1520-1555`）；客户端收到后调用 `aitoken/ack` 确认新积分（`home-v2.js:183-195`）。

### 15.4 `aitoken/ack`

- 请求：`POST /v2/vipcenter/aitoken/ack`，客户端构造 `{}`，中间件注入 `xsrf`，实际 body 只带 `xsrf`。
- 用途：确认新积分/任务完成提示，避免重复提示。
- 响应：客户端不读取。
- 调用条件：`newly_completed_task_ids` 非空时（`home-v2.js:183-195`）。
- **抓包实证 + 反编译实证**（主对话实测，脚本临时目录，可复现）。

