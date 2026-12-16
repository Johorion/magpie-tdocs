# 腾讯文档 AI 实测第二轮：chat 成功路径与五项能力

实测日期：2026-12-13，时间为北京时间（UTC+8）。

> 2026-12-16 复核更新见 `live-20261216.md`：模型显示名、`free`、pro 的能力与 context、未知模型原样发送、工具提示词与 4399xx 映射已变化；本文保留 2026-12-13 原始记录。当前实现结论以 `live-20261216.md`、`protocol.md` 与 `reconcile.md` 为准。

实测对象：`https://docs.qq.com` 的 Cookie 通道，目标是在第一轮 `live.md` 定位 11007 根因之后，验证 `/api/v6/agentgateway/*` 的成功路径、SSE 真实帧，以及图片、附件、工具、推理、视频五项能力。

证据等级沿用逆向文档的约定。本文件即原始记录来源，实测结论一律标 **抓包实证**，未执行项标 **未实测**。原始帧见 `captures/live2-*.sse.txt`，结构化摘要见 `captures/live2-summary.json`。全部凭据已脱敏，仓库内不存在可用于登录的完整凭据。

---

## 0. 结论速览

| # | 结论 | 证据等级 |
|---|---|---|
| 1 | TOK 修复有效：Cookie 只发一个 `TOK`（取 `docs.qq.com` 域，16 位 hex），`query xsrf`、`body xsrf` 与它同值，`runtimes` 预检返回 `retcode=0` | 抓包实证 |
| 2 | 文本 chat 成功：HTTP 200 + `text/event-stream`，事件序列 `RUN_STARTED → CUSTOM/TURN_MODEL → SESSION_STATUS_UPDATE → heartbeat → REASONING_* → TEXT_MESSAGE_* → USAGE_UPDATE → CUSTOM/CREDITS → RUN_FINISHED` | 抓包实证 |
| 3 | `RUN_STARTED.threadId` = `2132046712949485568`，且与该账号 `runtimes` 返回的 `runtime_id` 同值 | 抓包实证 |
| 4 | 同 thread 第二轮记得上一轮提问（回答「你刚才让我用一句话介绍我自己」），且该轮请求**不带 `contexts`** 也能成功 | 抓包实证 |
| 5 | 推理：`REASONING_MESSAGE_START/CONTENT/END` 真实出现；普通闲聊也有推理内容（文本题 `9.11 vs 9.9` 的推理 221 字符，工具题 3406 字符） | 抓包实证 |
| 6 | 工具：服务端执行 `Terminal`（`date` 命令），流内出现 `TOOL_CALL_START/ARGS/END/RESULT`，最终回答含服务器时间 `2026年12月13日 17:36:22` | 抓包实证 |
| 7 | 图片：`<docs-ai-image>` XML 内联被接受，模型回答「蓝色」；但图片 URL 文件名含 `logo_80`，不能排除模型从 URL 语义推断，属**弱证据** | 抓包实证（弱） |
| 8 | 附件：**未实测**。该账号 `runtimes` 返回 `items: []`，无 `file_id`/`artifacts`，仓库内也没有可用的文档列表接口 | 未实测 |
| 9 | 视频：不支持。返回纯文本拒绝（325 字符），无 `TOOL_CALL_*`、无 `ARTIFACTS` | 抓包实证 |
| 10 | 模型：`CUSTOM/TURN_MODEL` 首帧 `{"model_id":"auto","response_model_id":""}`，随后 `{"model_id":"auto","response_model_id":"hy4-flash-free"}`；请求里仍无模型字段 | 抓包实证 |
| 11 | 积分：6 轮 chat 的 `CUSTOM/CREDITS.points` 全部为 `0`，余额 `documentRemainingDisplay` 前后都是 `60.00` | 抓包实证 |
| 12 | `CUSTOM` 事件比逆向文档多 4 类：`TURN_MODEL`、`SESSION_STATUS_UPDATE`、`heartbeat`、`USAGE_UPDATE`；心跳是约 5 秒一帧的 `CUSTOM` 事件，不是 SSE 注释行 | 抓包实证 |

---

## 1. 环境与登录

| 项 | 值 |
|---|---|
| 浏览器 | 本机 Chrome `158.0.8127.107` |
| 启动参数 | `--remote-debugging-port=0`、`--user-data-dir=<mkdtemp>`、`--remote-allow-origins=*`、`--exclude-switches=enable-automation`、`--no-first-run`、`--no-default-browser-check`、`--disable-features=Translate`、`--disable-background-networking`、`--disable-sync`、`--disable-extensions`、`--new-window` |
| profile | `mkdtemp` 一次性目录，账号 `magpie-tdocs-login-`；实测结束已删除（`NO_TDOCS_PROFILE`） |
| 反自动化注入 | `Page.addScriptToEvaluateOnNewDocument` 注入 `navigator.webdriver=false`、`window.chrome`、`navigator.languages`；未使用 `--disable-blink-features=AutomationControlled` |
| 端口确认 | 读 `DevToolsActivePort` |
| 请求工具 | Node v24.22.3 原生 `fetch`，SSE 用 `response.body.getReader()` 逐块解码 |
| UA | 本轮未记录（第一轮见 `live.md` §1） |
| 账号 | `nick=文档***vb`，`uid=14***48`，`vip_level=1`（免费） |
| 登录入口 | 只打开 `https://docs.qq.com/desktop`；扫码后 `Storage.getCookies` 判定 `DOC_SID`/`SID` 与 `uid`+`uid_key` 均成立 |

登录后的 cookie 名（25 个，值全部脱敏）：

```
TOK, tgw_l7_route, traceid, hashkey, dark_mode_setting, fingerprint,
a_pk__02, a_sk__07__0WEB071JJOW4VSP7, a_sk__03, a_sk__05, low_login_enable,
a_pk__04, qimei, a_sk__10, uid, uid_key, utype, wx_appid, openid,
access_token, refresh_token, env_id, gray_user, DOC_SID, SID
```

`TOK` 选择规则与实测一致：按域优先 `docs.qq.com` > `.qq.com` > 任意，最终只保留一个；`query xsrf` 与 `body xsrf` 都取该值。第一轮 11007 的修复方案在本轮全部接口上成立。

**注意**：本轮未把登录态落盘到任何临时文件；profile 在实测结束时按第一轮硬规则删除，因此本轮结束后没有可复用的 cookie。

---

## 2. 预检 `runtimes`

请求：`POST /api/v6/agentgateway/runtimes`，body `{"page":1,"page_size":5,"channel":"home","xsrf":"<tok>"}`。

| 项 | 实测值 |
|---|---|
| 状态码 | 200 |
| `content-type` | `application/json` |
| 耗时 | 45 ms |
| 响应体前 500 字符 | `{"retcode":0,"msg":"成功","result":{"items":[],"pagination":{"page":1,"page_size":5,"total":0,"total_pages":0}}}` |
| `retcode` | 0 |

结论：预检通过，11007 未出现；`runtimes` 对无会话账号返回空列表，`items` 与 `pagination` 字段形状与 `protocol.md` §3.3 一致。

---

## 3. 逐步结果

所有 chat 请求统一带：`Origin: https://docs.qq.com`、`Referer: https://docs.qq.com/`、`Content-Type: application/json`、`Accept: text/event-stream`、单 `TOK` cookie、`query xsrf`、`body xsrf`。每轮都是新 thread（除上下文轮）。

总表（报文大小按原始帧文件字节数）：

| 步 | 场景 | 状态码 | `content-type` | 耗时 | threadId | 事件类型计数 | 文本摘要 | 积分事件 |
|---|---|---|---|---|---|---|---|---|
| 1 | 文本 chat | 200 | `text/event-stream` | 13183 ms | `2132046712949485568` | `RUN_STARTED`1、`CUSTOM`12、`REASONING_MESSAGE_START`1、`REASONING_MESSAGE_CONTENT`45、`REASONING_MESSAGE_END`1、`TEXT_MESSAGE_START`1、`TEXT_MESSAGE_CONTENT`3、`TEXT_MESSAGE_END`1、`RUN_FINISHED`1 | 44 字自我介绍 | `points=0` |
| 2 | 同 thread 第二轮 | 200 | `text/event-stream` | 8245 ms | `2132046712949485568` | `CUSTOM`7、`REASONING_*`1/31/1、`TEXT_*`1/1/1、`RUN_STARTED`1、`RUN_FINISHED`1 | 15 字，复述上一轮 | `points=0` |
| 3 | 推理 | 200 | `text/event-stream` | 19188 ms | `2132046803559055360` | `CUSTOM`13、`REASONING_*`1/36/1、`TEXT_*`1/72/1、`RUN_STARTED`1、`RUN_FINISHED`1 | 455 字，结论 `9.9 > 9.11` | `points=0` |
| 4 | 工具 | 200 | `text/event-stream` | 23435 ms | `2132046884681129984` | `CUSTOM`16、`REASONING_*`2/202/2、`TEXT_*`2/7/2、`TOOL_CALL_START/ARGS/END/RESULT`各 1、`RUN_STARTED`1、`RUN_FINISHED`1 | 53 字，含服务器时间 | `points=0` |
| 5 | 图片 | 200 | `text/event-stream` | 12029 ms | `2132046983951900672` | `CUSTOM`12、`REASONING_*`1/75/1、`TEXT_*`1/1/1、`RUN_STARTED`1、`RUN_FINISHED`1 | `蓝色` | `points=0` |
| 6 | 附件 | — | — | — | — | — | 跳过：无真实 `file_id` | — |
| 7 | 视频 | 200 | `text/event-stream` | 14225 ms | `2132047034971467776` | `CUSTOM`11、`REASONING_*`1/103/1、`TEXT_*`1/69/1、`RUN_STARTED`1、`RUN_FINISHED`1 | 325 字，明确拒绝生成视频 | `points=0` |

### 3.1 文本 chat（`live2-chat-text.sse.txt`）

请求 body：

```json
{"thread_id":"","messages":[{"role":"user","content_parts":[{"type":"text","text":"你好，用一句话介绍你自己"}]}],"contexts":[{"channel":"home","params":"{\"channel\":\"home\",\"fileId\":\"\"}"}],"xsrf":"<tok>"}
```

原始帧的真实顺序（节选，`data:` 行内 JSON）：

```
RUN_STARTED{threadId:"2132046712949485568"}
CUSTOM{name:"TURN_MODEL", value:{model_id:"auto", response_model_id:"", response_model_name:""}}
CUSTOM{name:"SESSION_STATUS_UPDATE", value:{status:"completed"}}
CUSTOM{name:"SESSION_STATUS_UPDATE", value:{status:"completed"}}
CUSTOM{name:"heartbeat", value:null}
CUSTOM{name:"SESSION_STATUS_UPDATE", value:{status:"working"}}
CUSTOM{name:"SESSION_STATUS_UPDATE", value:{status:"planning"}}
CUSTOM{name:"heartbeat", value:null}
CUSTOM{name:"TURN_MODEL", value:{model_id:"auto", response_model_id:"hy4-flash-free", response_model_name:""}}
REASONING_MESSAGE_START ... REASONING_MESSAGE_CONTENT × 45 ... REASONING_MESSAGE_END
TEXT_MESSAGE_START → TEXT_MESSAGE_CONTENT × 3 → TEXT_MESSAGE_END
CUSTOM{name:"SESSION_STATUS_UPDATE", value:{status:"completed"}}
CUSTOM{name:"USAGE_UPDATE", value:{cached_read_tokens:1024, cached_write_tokens:0, input_tokens:37428, model_id:"auto", output_tokens:173, size:256000, used:37428}}
CUSTOM{name:"SESSION_STATUS_UPDATE", value:{status:"completed"}}
CUSTOM{name:"CREDITS", value:{points:0, points_display:"0.00"}}
RUN_FINISHED
```

回答全文（44 字）：

> 你好，我是腾讯文档 AI，能帮你完成文档、表格、幻灯片等各类腾讯文档的创作、编辑与分析。

要点：

- **普通闲聊也有推理**：`REASONING_MESSAGE_CONTENT` 45 帧、合计 276 字符。该模型是「先推理再回答」模式，不是只有推理题才出 `REASONING_*`。
- `TURN_MODEL` 每轮出现两次：第一次 `response_model_id` 为空，第二次填 `hy4-flash-free`。请求侧 `model_id` 固定 `"auto"`。
- `USAGE_UPDATE` 给出 token 计量（输入 37428、输出 173、缓存读 1024）。
- 每帧都带 `type`、`timestamp`、`threadId`；部分 `CUSTOM` 还带 `offset` 与 `epoch`。

### 3.2 同 thread 第二轮（`live2-chat-context.sse.txt`）

请求 body（按任务要求**不带 `contexts`**，只带 `thread_id` 与 `messages`）：

```json
{"thread_id":"2132046712949485568","messages":[{"role":"user","content_parts":[{"type":"text","text":"我刚才问了你什么？只回答一句话"}]}],"xsrf":"<tok>"}
```

结果：HTTP 200 + SSE，`retcode` 未出现，`RUN_STARTED` 返回同一个 threadId。

回答全文（15 字）：

> 你刚才让我用一句话介绍我自己。

结论：服务端按 `thread_id` 复用上下文；`contexts` 在后续轮不是必需字段（至少对 `home` 渠道成立）。

### 3.3 推理（`live2-chat-reasoning.sse.txt`）

问题：「9.11 和 9.9 哪个大？请一步步推理后再给结论」。

| 指标 | 值 |
|---|---|
| `REASONING_MESSAGE_*` | 开始 1、内容 36 帧 / 221 字符、结束 1 |
| `TEXT_MESSAGE_*` | 开始 1、内容 72 帧 / 455 字符、结束 1 |
| 结论 | `9.9 > 9.11`，并把「版本号/日期直觉」当误区解释 |

回答结论原文：

> **结论：9.9 更大。**

要点：`REASONING_*` 与 `TEXT_MESSAGE_*` 是两条独立消息 id 的流，推理在前、正文在后；客户端只需分别累积 `delta`。

### 3.4 工具（`live2-chat-tool.sse.txt`）

问题：「现在几点？如果你不能查时间就直说」。

流内工具调用：

```
TOOL_CALL_START{toolCallId:"chatcmpl-tool-bb9a452c68021931", toolCallName:"Terminal"}
TOOL_CALL_ARGS{delta:"{\"command\":\"date '+%Y-%m-%d %H:%M:%S %Z (%z)'\",\"description\":\"获取系统当前日期和时间\"}"}
TOOL_CALL_END
TOOL_CALL_RESULT{content:"{\"exitCode\":0,\"interrupted\":false,\"sandboxDenied\":false,\"signal\":null,\"stderrBytesTruncated\":0,\"stderr_bytes\":0,\"stdoutBytesTruncated\":0,\"stdout_bytes\":32,\"tool_error_code\":\"0\"}"}
```

最终回答（53 字）：

> 我来帮你查一下当前时间。现在是 **2026年12月13日 17:36:22**（北京时间，UTC+8）。

要点：

- 工具名是 `Terminal`，参数是 shell 命令；工具在**服务端执行**，客户端没有回传 `toolResults`。
- 线上的 `TOOL_CALL_RESULT.content` **只有执行元数据**（退出码、stdout 字节数），不含 stdout 文本；模型仍拿到了 `date` 的输出并写进回答。协议实现必须把 `TOOL_CALL_RESULT` 当元数据透传，不能指望它携带工具输出。
- `USAGE_UPDATE` 在工具轮明显变大：`input_tokens 75729`、`output_tokens 861`（多了一次工具往返），但 `used` 仍是 38297。
- 该轮 `REASONING_MESSAGE_CONTENT` 202 帧、3406 字符，推理内容为英文。

### 3.5 图片（`live2-chat-image.sse.txt`）

`content_parts` 为两个 text：问题 + XML 内联图片。

```json
[
  {"type":"text","text":"这张图是什么颜色？只回答颜色词"},
  {"type":"text","text":"<docs-ai-image filename=\"logo.png\" mime-type=\"image/png\">https://docs.gtimg.com/docs-design-resources/mobile/png@3x/logo_80@3x-e197aba6d2.png</docs-ai-image>"}
]
```

结果：HTTP 200 + SSE，无工具调用，回答 2 字：

> 蓝色

要点：

- 服务端接受 `<docs-ai-image>` XML 内联，不需要图片 part 类型；与 `protocol.md` §8.3 一致。
- **证据强度有限**：URL 文件名是 `logo_80`，推理内容提到「看给的链接是 logo_80@3x，腾讯文档的 logo 是蓝色」，不能排除模型从 URL/文件名推断颜色。要排除这一点，需用一张文件名与内容无关的图片重测，本轮未做。

### 3.6 附件（未实测）

尝试逻辑：先 `POST /runtimes`（`page_size:50`）找 `file_id` 或 `items[].artifacts[].file_id`。实测结果：

- 预检时 `items` 为空；
- 5 轮 chat 之后再次拉取，`items` 只有 4 条（文本/上下文同一 thread、推理、工具、图片），每条只有 `runtime_id`、`runtime_name`、`display_state:"done"`，**没有 `file_id`、没有 `artifacts`**；
- 仓库内没有可用的文档列表接口（`endpoints.json` 只有 agentgateway 与 vipcenter 路径）。

因此附件步跳过，未产出 `live2-chat-attachment.sse.txt`。`online_doc` part 的服务端行为仍**未实测**。

### 3.7 视频（`live2-chat-video.sse.txt`）

问题：「帮我生成一个 5 秒的视频」。

结果：HTTP 200 + SSE，无 `TOOL_CALL_*`、无 `ARTIFACTS`、无 `RUN_ERROR`，纯文本拒绝。回答开头：

> 抱歉，我目前**不支持生成视频**。我是腾讯文档全品类 AI 助手，能力集中在在线文档协作与内容生成上。

随后给出 PPT、网页/落地页、文档/表格/收集表/智能表三类替代方案。结论：视频生成**不支持**；服务端不会为此发起工具调用或产物。

---

## 4. 五项能力结论

| 能力 | 结论 | 条件 / 依据 |
|---|---|---|
| 图片 | **支持**（弱证据） | 图片必须以 `<docs-ai-image filename mime-type>url</docs-ai-image>` XML 文本内联；服务端可访问图片 URL。本轮回答正确，但 URL 语义可能参与推断，未用无关图片排除 |
| 附件 | **未实测** | 需要真实腾讯文档 `file_id` 的 `online_doc` part；本账号 `runtimes` 无 `file_id`/`artifacts`，仓库无文档列表接口 |
| 工具 | **支持** | 服务端内置 `Terminal`，流内下发 `TOOL_CALL_START/ARGS/END/RESULT` 并自行执行；客户端只需要透传事件，不需要执行工具或回传 `toolResults` |
| 推理 | **支持** | 每轮都有 `REASONING_MESSAGE_START/CONTENT/END`，普通闲聊也推理；文本与推理是两条独立流 |
| 视频 | **不支持** | 纯文本拒绝，无工具、无产物、无错误码 |

---

## 5. 积分消耗

`POST /v2/vipcenter/aitoken/get-v2` 的 `result.documentRemainingDisplay`：

| 时点 | 值 |
|---|---|
| 预检前 | `60.00` |
| 文本后 | `60.00` |
| 上下文后 | `60.00` |
| 推理后 | `60.00` |
| 工具后 | `60.00` |
| 图片后 | `60.00` |
| 视频后 | `60.00` |

6 轮 chat 的 `CUSTOM/CREDITS` 全部是 `{"points":0,"points_display":"0.00"}`，与余额不变一致。

结论：

- 本账号本轮 6 轮对话**没有扣积分**。
- 不能据此断言「永久免费」：可能是免费期、`hy4-flash-free` 的 0 点定价，或扣费延迟。单轮成功对话的实际成本仍无法从本轮数据确定。

---

## 6. 与逆向文档不一致 / 需要补充

| 编号 | 文档现状 | 本轮实测 | 建议修订 |
|---|---|---|---|
| R1 | `protocol.md` §2.2 与 §10.3 说 `TOK` 由客户端随机生成（8 位 hex） | PC 通道用服务端下发的 16 位 hex `TOK`，单值三处同发，全部接口 `retcode=0` | 以 `live.md` §9 的修复方案为准；小程序随机值仅作旁证 |
| R2 | `live.md` §11 把 chat 成功路径、SSE 序列、`threadId`、上下文复用、`runtimes` 列为未实测 | 本轮全部实测通过 | 关闭 `live.md` §11 第 1–4、7 项 |
| R3 | `live.md` D7 把「agentgateway 接受 PC Cookie」列为未决 | 本轮 PC Cookie 下 6 轮 chat 全部 200 + SSE | 升级为抓包实证 |
| R4 | `protocol.md` §4.3 的 `CUSTOM` 枚举只有 5 类 | 新增 `TURN_MODEL`、`SESSION_STATUS_UPDATE`、`heartbeat`、`USAGE_UPDATE` | 补进 §4.3，并注明 `heartbeat` 是约 5 秒一帧的 `CUSTOM` 事件 |
| R5 | `protocol.md` §6.3 说默认模型与上游供应商未决 | `TURN_MODEL` 给出 `model_id:"auto"` → `response_model_id:"hy4-flash-free"` | 记录模型名；请求仍无模型字段的结论不变 |
| R6 | `protocol.md` §4.2 未说明推理事件的出现条件 | 普通闲聊也出 `REASONING_*`（45 帧 / 276 字符） | 补充「推理默认开启，不限于推理题」 |
| R7 | `protocol.md` §3.1 说 `contexts` 必填（客户端总是带） | 同 thread 第二轮不带 `contexts` 仍成功 | 补充「后续轮可省略 `contexts`」 |
| R8 | `protocol.md` §4.2 的 `TOOL_CALL_RESULT` 未说明字段形状 | 线上 `content` 只有 `exitCode/stdout_bytes` 等元数据，无 stdout 文本 | 补充「工具输出不进 `TOOL_CALL_RESULT`」 |
| R9 | `protocol.md` §12 第 2 条把 SSE 心跳列为未决 | 心跳是 `data:` 帧，`type:"CUSTOM"`、`name:"heartbeat"`、`value:null`，间隔约 5001 ms | 关闭该未决 |
| R10 | `live.md` 未记录 `RUN_STARTED.threadId` 与 `runtime_id` 的关系 | 文本 thread `2132046712949485568` 在 `runtimes` 里就是 `runtime_id` | 确认 `protocol.md` §5.1 的「同值」结论 |

补充观察（文档未覆盖）：

- 每帧都带 `timestamp`（毫秒）与 `threadId`；部分 `CUSTOM` 还带 `offset`、`epoch`，为续读（`readstream`）提供了可对齐的偏移信息。
- `runtimes` 项 `runtime_name` 取首条用户消息前若干字符（如「你好，用一句话介绍你自己」「这张图是什么颜色？只回答颜色词\n<doc…」），`display_state` 为 `done`。
- `SESSION_STATUS_UPDATE` 的状态序列实测为 `completed → working → planning → completed`；`completed` 可能先于 `working` 出现（流开始时的初始状态同步）。

---

## 7. 未决 / 未实测

| # | 项 | 原因 |
|---|---|---|
| 1 | 附件 `online_doc` part 的服务端行为 | 无真实 `file_id`；本账号无会话产物 |
| 2 | 图片是否真正读取像素 | 已关闭：2026-12-13 用 `https://httpbin.org/image/png` 实测，模型回答「猪」；该 URL 与 httpbin 仓库 `pig_icon.png` 的 SHA256 相同，文件名不含内容提示，见 §10.3 |
| 3 | `cancel` 的响应与流是否立刻停止 | 本轮未测 |
| 4 | `history` 的 `next_cursor` / `messages` / `display_state` | 本轮未测 |
| 5 | `readstream` 的 cursor 语义 | 依赖 history 与在跑的 run，本轮未测 |
| 6 | `RUN_FINISHED` 之后服务端是否立即关流 | 客户端在 `RUN_FINISHED` 后主动取消读取；服务端是否主动关流未观察 |
| 7 | 单轮积分成本 | `hy4-flash-free` 短对话仍是 `points=0`；长上下文切 `deepseek-v4.1-flash` 的单次请求把余额从 96.94 降到 63.12（约 33 积分），见 §10.6 |
| 8 | `runtimes` 的 `updated_at` / `pinned` / `artifacts` 字段 | 本账号列表项未返回这些字段，未逐字段记录原始响应 |
| 9 | 图片/附件在非 `home` 渠道（`desktop`）的行为 | 本轮只测 `home` |

---

## 8. 原始文件索引

| 文件 | 大小 | 内容 |
|---|---|---|
| `captures/live2-chat-text.sse.txt` | 14527 B | 文本 chat 原始帧 |
| `captures/live2-chat-context.sse.txt` | 10033 B | 同 thread 第二轮原始帧 |
| `captures/live2-chat-reasoning.sse.txt` | 27683 B | 推理题原始帧 |
| `captures/live2-chat-tool.sse.txt` | 54499 B | 工具调用原始帧（含 `TOOL_CALL_*`） |
| `captures/live2-chat-image.sse.txt` | 20256 B | 图片 XML 内联原始帧 |
| `captures/live2-chat-video.sse.txt` | 42205 B | 视频请求原始帧 |
| `captures/live2-summary.json` | 215101 B | 每轮请求体、状态码、事件计数、文本/推理全文、工具调用、积分与额度；已脱敏 |
| `captures/live2-chat-attachment.sse.txt` | 不存在 | 附件步跳过 |

脱敏规则：`uid`/`tinyid` 保留前 2 后 2；`nick` 保留前 2 后 2；`uid_key`/`DOC_SID`/`SID`/`TOK`/`openid`/`access_token`/`refresh_token`/`hashkey` 全掩码。SSE 帧内不含 cookie 值。

---

## 9. 复现要点

1. 受控 Chrome：`--remote-debugging-port=0` + 一次性 `--user-data-dir`，`Page.addScriptToEvaluateOnNewDocument` 注入 `navigator.webdriver=false`、`window.chrome`、`navigator.languages`。
2. 只导航 `https://docs.qq.com/desktop`；轮询 `Storage.getCookies`，用 `user_info` 探测登录态。
3. Cookie 去重：`TOK` 只保留一个（域优先 `docs.qq.com`）；`query xsrf` = `body xsrf` = `cookie TOK`。
4. 先 `POST /api/v6/agentgateway/runtimes` 预检 `retcode=0`；返回 11007 立即停。
5. chat body：`thread_id` 首轮空串、后续用上轮 `RUN_STARTED.threadId`；`messages` 只放最后一条 user 消息；`content_parts` 用 `text`（图片用 `<docs-ai-image>` XML 文本内联，附件用 `online_doc` part）。
6. SSE 读取：按 `\n\n` 切帧，取 `data:` 行 JSON 的 `type`；`RUN_FINISHED`/`RUN_ERROR` 后主动取消读取；心跳是 `CUSTOM/heartbeat`，不要当错误。
7. 每轮记录 `RUN_STARTED.threadId`、`TURN_MODEL.response_model_id`、`USAGE_UPDATE`、`CUSTOM/CREDITS.points`，并用 `aitoken/get-v2` 前后对比余额。

---

## 10. 2026-12-13 模型与限额补测（插件链路）

本节是第二轮之后的补测，证据等级仍为 **抓包实证**。全部请求经插件 `auth.loader` 返回的 `fetch` 发出：`getAuth` 返回 `~/.config/magpie/plugin-auth.json` 的 `tdocs` 账号（只读），`fetchImpl` 在插件外只克隆响应做原始帧统计，不直接请求上游。测试日期 2026-12-13，北京时间。

### 10.1 文本与工具（改名前后复测）

| 场景 | 状态码 | 耗时 | `response_model_id` | 结果 | `USAGE_UPDATE` |
|---|---|---|---|---|---|
| 文本「用一句话介绍你自己」 | 200 | 12618 ms | `hy4-flash-free` | 正文 88 字 + 推理 250 字，`finish_reason:"stop"`（0.1.2 复测；首次 79 字 + 396 字） | input 37428 / output 176 |
| 工具 `get_server_time` | 200 | 27740 ms | `hy4-flash-free` | `delta.tool_calls[0].function = {"name":"get_server_time","arguments":"{}"}`，`finish_reason:"tool_calls"`（0.1.2 复测；首次 1202 output tokens） | input 37543 / output 2423 |

结论：`TURN_MODEL` 两次都先给 `{"model_id":"auto","response_model_id":""}`，再给 `{"model_id":"auto","response_model_id":"hy4-flash-free","response_model_name":""}`。上游 name 为空，所以模型条目显示名用实际 id。

### 10.2 视觉（公网 PNG）

请求：`content` 数组放 `{"type":"text","text":"这张图里是什么动物？只回答动物名称。"}` 与 `{"type":"image_url","image_url":{"url":"https://httpbin.org/image/png"}}`；插件把它转成 `<docs-ai-image filename="image" mime-type="image/png">https://httpbin.org/image/png</docs-ai-image>` 内联。

| 项 | 实测值 |
|---|---|
| 状态码 / 耗时 | 200 / 21202 ms（0.1.2 复测；首次 21236 ms） |
| 回答 | `猪` |
| 服务端工具 | `TOOL_CALL_START/ARGS/END/RESULT` 各 2 次，模型自行下载并查看图片 |
| `response_model_id` | `hy4-flash-free` |
| `USAGE_UPDATE` | input 112963 / output 238（首次 112845 / 199），`size:256000` |

图片内容核对：`https://httpbin.org/image/png` 的响应 SHA256 为 `541a1ef5373be3dc49fc542fd9a65177b664aec01c8d8608f99e6ec95577d8c1`，与 httpbin 仓库 `httpbin/templates/images/pig_icon.png` 完全一致；URL 路径不含动物名，回答正确，`capabilities.input.image` 记为 `true`。

### 10.3 上下文阶梯

每次请求都新建 session，首轮发完整 prompt；文本是「标记 + 重复填充段落 + 末尾问题」。400000 字符起在正文中点额外放一个 `MID-` 标记，末尾问题要求同时输出 `MID-` 与 `CTX-` 两个标记，用来发现中途截断。

| 请求字符 | 状态码 | `input_tokens` | `response_model_id` | 中点/末尾标记 | 备注 |
|---|---|---|---|---|---|
| 2048 | 200 | 38636 | `hy4-flash-free` | 末尾命中 | 44 s |
| 8192 | 200 | 42230 | `hy4-flash-free` | 末尾命中 | |
| 16384 | 200 | 46395 | `hy4-flash-free` | 末尾命中 | |
| 32768 | 200 | 56929 | `hy4-flash-free` | 末尾命中 | |
| 65536 | 200 | 74877 | `hy4-flash-free` | 末尾命中 | |
| 131072 | 200 | 107533 | `hy4-flash-free` | 末尾命中 | |
| 262144 | 200 | 177645 | `hy4-flash-free` | 末尾命中 | |
| 380000 | 200 | 240694 | `hy4-flash-free` | 末尾命中 | |
| 400000 | 200 | 260701 | `hy4-flash-free` | 中点+末尾命中 | 28845 ms |
| 500000 | 200 | 304879 | `hy4-flash-free` | 中点+末尾命中 | |
| 800000 | 200 | 483964 | `hy4-flash-free` | 中点+末尾命中 | |
| 1200000 | 200 | 719253 | `hy4-flash-free` | 中点+末尾命中 | |
| 1600000 | 200 | 984326 | `deepseek-v4.1-flash`（`Deepseek-V4.1-Flash`） | 中点+末尾命中 | 上游切模型，55309 ms |
| 1700000 | 200 | 966140 | `deepseek-v4.1-flash`（`Deepseek-V4.1-Flash`） | 中点+末尾命中 | 26577 ms |
| 1710000 | 200 + `RUN_ERROR` | 0 | 只有首帧 `TURN_MODEL`（`response_model_id` 为空） | 未命中 | `retcode 439966：对话内容超出模型上限`，46505 ms |
| 1737500 | 200 + `RUN_ERROR` | 0 | 同上 | 未命中 | 439966，49831 ms |
| 1775000 | 200 + `RUN_ERROR` | 0 | 同上 | 未命中 | 439966，50579 ms |
| 1850000 | 200 + `RUN_ERROR` | 0 | 同上 | 未命中 | 439966，50627 ms |
| 2000000 | 200 + `RUN_ERROR` | 0 | 同上 | 未命中 | 439966，53058 ms |

结论：

- 仍 200 的最大值：**1700018 字符 / 966140 input tokens**，两个标记都命中，无 `RUN_ERROR`。
- 开始报错的最小值：**1710018 字符**。HTTP 仍是 200，SSE 里先回一条 TEXT_MESSAGE「这段对话内容太多…」，随后 `RUN_ERROR`：`retcode:439966`、`message:"对话内容超出模型上限"`；插件把它转成 `provider_error` 错误帧。失败请求不扣积分（余额保持 29.43）。
- 1600000 字符起上游把 `response_model_id` 从 `hy4-flash-free` 切到 `deepseek-v4.1-flash`；1700000 字符仍在这个模型上成功，1710000 字符起超限，说明实际可用上限约 **100 万 token**。
- `USAGE_UPDATE.size` 在 `hy4-flash-free` 上为 `256000`，但 `used` 可超过它（1200000 字符时 `input_tokens:719253` 仍为 `hy4-flash-free`），`size` 不是硬拒绝阈值。
- `limit.context` 取实测边界 **1000000**；超过后上游返回 439966，插件原样转错误，不改写、不重试。

### 10.4 输出上限

任务：生成 N 个用户对象的 JSON 数组，每个对象含 `id`、`name`、`email`、`bio`（bio 至少 80 个汉字），要求只输出 JSON、不省略对象。`max_tokens` 未生效：插件的上游 body 只有 `thread_id`、`messages`、`contexts`（`src/chat.mjs` 的 `chatBodyOf`），不转发宿主 `max_tokens`；结论按实际 `USAGE_UPDATE.output_tokens` 记。

| N | 状态码 | 正文字符 | `output_tokens` | 完整性 | `response_model_id` |
|---|---|---|---|---|---|
| 20 | 200 | 3034 | 3363 | 20 个对象，`]` 结束 | `deepseek-v4.1-flash` |
| 100 | 200 | 22589 | 17518 | 100 个对象，`]` 结束，`finish_reason:"stop"` | `hy4-flash-free` |
| 200 | 200 | 39576 | 31707 | 200 个对象，`]` 结束，`finish_reason:"stop"` | `hy4-flash-free` |
| 300 | 200 | 49386 | 31607 | 300 个对象，`]` 结束，`finish_reason:"stop"` | `hy4-flash-free` |
| 350 | 200 | 21636 | 10996 | 只输出 100 个对象，`]` 结束；模型没有遵守 N | `hy4-flash-free` |
| 400（禁止工具） | 200 | 60413 | 39973 | 输出到第 320 个对象后被截断，无 `]`，`finish_reason:"stop"` | `hy4-flash-free` |
| 400（不禁止工具） | 200 | 103 | 9805 | 未内联输出，模型改用服务端文件工具生成 `users.json` | `hy4-flash-free` |

`max_tokens` 验证：请求体带 `max_tokens:10` 与 5 对象任务，插件发往上游的 body 键为 `thread_id`、`messages`、`contexts`、`xsrf`，`requestHasMaxTokens:false`；上游仍返回 1615 completion tokens、5 个完整对象。宿主 `max_tokens` 不转发，上游也不读取。

结论：400 个对象一次生成到 **39973 completion tokens / 60413 字符**，在 320 个对象处被截断，无 `]`；300 个对象一次生成 **31607 completion tokens / 49386 字符**并完整结束。最大完整输出实测到 31707 tokens（200 对象），最大生成量实测到 39973 tokens（400 对象的截断输出）。`limit.output` 取 **40000** 档；`finish_reason` 始终是 `stop`，上游不返回 `length`，无法从协议字段区分截断。

### 10.5 模型条目结论

| 项 | 值 | 依据 |
|---|---|---|
| 模型 id | `hy4-flash-free` | `TURN_MODEL.response_model_id`（文本、工具、视觉、200 对象输出均命中） |
| 显示名 | `hy4-flash-free` | 上游 `response_model_name` 为空，按规则用实际 id |
| 长上下文路由 | `deepseek-v4.1-flash` | 1600000、1700000 字符请求的 `TURN_MODEL`，`response_model_name:"Deepseek-V4.1-Flash"` |
| `limit.context` | 1000000 | 实测 1700018 字符通过、1710018 字符起 439966 |
| `limit.output` | 40000 | 最大生成量实测 39973（400 对象截断），最大完整输出 31707 |
| `capabilities.input.image` | true | 10.2 回答「猪」 |
| `capabilities.toolcall` | true | 10.1 `finish_reason:"tool_calls"` |
| `capabilities.reasoning` | true | 每轮都有 `REASONING_MESSAGE_*` |

### 10.6 积分消耗

| 时点 | 余额 |
|---|---|
| 本轮开始 | 96.94 |
| 1600000 字符上下文后 | 63.12 |
| 1700000 字符上下文后 | 29.96 |
| 20 对象输出后 | 29.43 |

`hy4-flash-free` 的普通文本、工具、视觉、100/200 对象输出均为 `CREDITS.points=0`；1600000 与 1700000 字符请求切到 `deepseek-v4.1-flash`，两次各扣约 33 积分。

---

## 11. 固定模型字段实测（2026-12-13，插件链路）

目标：确认 `/chat` 能否在请求里固定 `hy4-flash-free` 或 `deepseek-v4.1-flash`。全部请求用真实账号，经插件 `src/http.mjs` 的 `apiPost` 发到 `https://docs.qq.com/api/v6/agentgateway/chat`；凭据来自 `~/.config/magpie/plugin-auth.json` 的 `tdocs`，只读。最终实现经插件 `auth.loader` 复测（§11.5）。

### 11.1 静态证据

| 检索范围 | 字段 | 命中 | 结论 |
|---|---|---|---|
| `packages/miniapp-home/deps/74.js` | `model_key` / `model_id` / `response_model_id` / `TURN_MODEL` / `agent_id` / `agent_config` / `task_type` / `channel_id` | 0 | 客户端不发这些字段 |
| `74.js` | `modelId` | 6 | 只在积分埋点 `observeCreditsUsed`（`74.js:10390`、`10534-10538`），无请求生产者 |
| `74.js` | `scene` | 3 | 只有埋点 `sceneClick`（`74.js:18292-18297`） |
| `74.js` | `sessions` | 27 | 本地会话列表 UI，不是服务端 session 创建 |
| 全部 miniapp JS | `model_key` / `model_id` / `response_model_id` / `TURN_MODEL` / `agent_id` / `agent_config` / `task_type` / `session_settings` | 0 文件 | 服务端字段，客户端不读不写 |
| 全部 miniapp JS | `channel_id` | `deps/18.js` | 文档接口字段，与模型无关 |

`/chat` body 构造（`74.js:15421-15449`）只有 `thread_id`、`messages`、`contexts`，可选 `resume`、`toolResults`；`contexts[0].params` 是 `JSON.stringify(docsMeta)`，`docsMeta` 只有 `channel`、`fileId`、`hiddenContext`。`runtimes` 请求（`74.js:21497-21508`）只有 `page`、`page_size`、`channel`、`file_id`；`MpSessionService.newSession()` 是空函数（`74.js:21525-21530`），没有 session 创建接口。

真实账号 history 返回 `session_settings`：

```json
{"model":{"model_id":"auto","thinking_level":"","context_window":0},"economy_mode":""}
```

该字段只出现在 history 响应，客户端不读，也没有写入口。

### 11.2 `/chat` body 候选

每次只改一个字段，短提示「只回答一个字：好」，读 `TURN_MODEL.response_model_id` / `TURN_MODEL.model_id` 与 `USAGE_UPDATE`。

| 字段 / 形状 | HTTP | `TURN_MODEL` 结果 | 错误或积分 |
|---|---|---|---|
| 无字段（baseline） | 200 | `auto` → `response_model_id:"hy4-flash-free"` | 0 |
| `model: "deepseek-v4.1-flash"`（字符串） | 200 | 无 `TURN_MODEL` | `RUN_ERROR 11607`：`proto: syntax error (line 1:188): unexpected token "deepseek-v4.1-flash"`；0 |
| `model: {"model_id":"deepseek-v4.1-flash"}` | 200 | `model_id:"deepseek-v4.1-flash"`、`response_model_id:""` | 0.04；`usage.model_id` 为 deepseek，`size:300000` |
| `model: {"model_id":"deepseek-v4.1-flash","thinking_level":"","context_window":0}` | 200 | 同上 | 0.04 |
| `model: {"modelId":"deepseek-v4.1-flash"}` | 200 | 同上 | 0.04 |
| `model: {"model_id":"auto"}` | 200 | `auto` → `hy4-flash-free` | 0 |
| `model: {"model_id":"hy4-flash-free"}` | 200 | 无 | `RUN_ERROR 439923`：所选模型不存在或未开放 |
| `model: {"model_id":"Deepseek-V4.1-Flash"}` | 200 | 无 | 439923 |
| `model: {"model_id":"deepseek-v4.1"}` / `"deepseek"` | 200 | 无 | 439923 |
| `model: {"id":"deepseek-v4.1-flash"}` / `{"name":...}` / `{"model":...}` | 200 | `auto` → hy4 | 0，字段被忽略 |
| `model_id` / `model_key` / `response_model_id` / `agent_id` / `agentId` / `channel_id` / `scene` / `task_type` / `agent_type` / `agent` / `route`（顶层字符串） | 200 | `auto` → hy4 | 0，全部忽略 |
| `agent_config` / `model_config` / `config` / `settings` / `options` / `session_settings`（顶层对象） | 200 | `auto` → hy4 | 0，全部忽略 |
| `economy_mode: true` | 200 | 无 | `RUN_ERROR 11607` proto 语法错误；字段会被解析，但布尔类型不对，且不选模型 |
| `contexts[0].params` 内加 `model` / `model_id` / `model_key` / `agent_id` / `agentId` / `scene` / `task_type` / `session_settings` / `economy_mode` | 200 | `auto` → hy4 | 0，全部忽略 |

### 11.3 runtime / session 候选

| 操作 | 结果 |
|---|---|
| `POST /runtimes` 加 `model` / `model_id` / `model_key` / `session_settings` / `agent_id` | `retcode 0`，随后 chat 仍是 `auto` → hy4；0 |
| `POST /runtimes` 后再 chat（不带模型字段） | 无 session 创建效果，chat 仍是 hy4 |
| `contexts[0].channel="desktop"` | `auto` → hy4；0 |
| 新 thread 的 chat body 加 `session_settings` | 忽略；history 仍为 `model_id:"auto"` |
| 同 thread 后续不带模型字段 | 仍是 hy4（未设置过 deepseek） |
| `newSession()` | 空函数，没有请求；无 session 创建接口 |

### 11.4 thread 粘滞

| 步骤 | `TURN_MODEL` | 积分 |
|---|---|---|
| 新 thread + `model:{model_id:"deepseek-v4.1-flash"}` | deepseek | 0.04 |
| 同 thread 再带 deepseek | deepseek | 0.03 |
| 同 thread 不带字段 | 仍是 deepseek（粘滞） | 0.04 |
| hy4 新 thread | auto → hy4 | 0 |
| hy4 thread 带 deepseek | deepseek | 0.03 |
| 同 thread 不带字段 | 仍是 deepseek | 0.04 |
| deepseek thread 带 `model:{model_id:"auto"}` | auto → hy4 | 0 |
| 之后不带字段 | 仍是 hy4 | 0 |
| 新 thread 带 auto | auto → hy4 | 0 |
| auto thread 带 deepseek 再带 auto | deepseek → hy4 | 0.03 / 0 |

结论：模型绑定在 thread 上；不带字段不会切回，必须显式发 `auto`。插件因此对默认条目发 `auto`，对固定条目发 deepseek，避免切换后粘在旧模型。

### 11.5 实现与插件链路复测

`provider.models` 增加 `deepseek-v4.1-flash`（显示名 `Deepseek-V4.1-Flash`）；`chatBodyOf` 按选中模型附加 `model: {model_id}`：`hy4-flash-free` → `auto`，`deepseek-v4.1-flash` → 同名 id，未知 id 不加字段。两个条目 `limit` 均为 1000000/40000；deepseek 输出上限未单独实测，沿用同档。

经插件 `auth.loader` 复测（同一账号）：

| 场景 | 上游 body `model` | `TURN_MODEL` | 积分 |
|---|---|---|---|
| 默认 `hy4-flash-free` | `{"model_id":"auto"}` | auto → hy4 | 0 |
| 固定 `deepseek-v4.1-flash` | `{"model_id":"deepseek-v4.1-flash"}` | deepseek | 0.04 |
| 未知 model | 无字段 | auto → hy4 | 0 |
| 固定 deepseek + 工具 | `{"model_id":"deepseek-v4.1-flash"}` | deepseek，`finish_reason:"tool_calls"` | 0.07 |

测试期间余额 29.43 → 28.95；hy4 请求 0，deepseek 短请求 0.03–0.07。0.1.4 增加 `deepseek-v4-pro`，候选与余额见 §12。

---

## 12. 模型目录与候选探测（2026-12-13）

目标：找模型列表接口，并用最短请求探测候选 id。余额从 28.95 开始，单次成功消耗超过预期时停止。

### 12.1 静态检索

| 检索范围 | 字段 | 命中 |
|---|---|---|
| 全部 `OUTPUT/腾讯文档` JS | `models` / `model_id` / `model_key` / `model_list` / `modelList` / `available_models` / `supported_models` / `deepseek` / `hy4` / `hunyuan` / `混元` / `TURN_MODEL` | 0 文件 |
| `packages/miniapp-home/deps/74.js` | `modelId` | 6，只在积分埋点 `observeCreditsUsed` |
| `74.js` | `agentgateway` | 只在端点常量与请求工厂 |
| `docs/reverse/tdocs/endpoints.json` | `agentgateway.*` | 只有 chat、readstream、runtimes、runtime/delete、runtime/rename、runtime/pin、cancel、history、runtime/artifacts、feedback；没有 models/model-list |
| `docs/reverse/tdocs/protocol.md` | `model` | §6.2 明确没有 `/models`、`/model/list`；§6.1 只有服务端可选的 `model:{model_id}` |

仓库文档里的候选字符串只有 `hy4-flash-free`、`deepseek-v4.1-flash`、`deepseek-v4.1` 前缀；`deepseek-v4-pro`、`deepseek-v4-flash`、`hy4`、`hy4-flash`、`hunyuan-turbos`、`hunyuan-2.0` 在包与仓库文档中均无命中，属于用户指定候选。

### 12.2 `/runtimes` 与 `/history` 原始响应

`POST /api/v6/agentgateway/runtimes`（`page:1`、`page_size:20`、`channel:"home"`、`file_id:""`）：

| 项 | 值 |
|---|---|
| HTTP / retcode | 200 / 0，`msg:"成功"` |
| `result` 键 | `items`、`pagination` |
| `items[]` 键 | `runtime_id`、`runtime_name`、`created_at`、`updated_at`、`pinned`、`artifacts`、`pinned_at`、`display_state`、`turn_id`、`unread` |
| 模型相关字段 | 无 |

`POST /api/v6/agentgateway/history`（取列表第一条 `runtime_id`）：

| 项 | 值 |
|---|---|
| HTTP / retcode | 200 / 0，`msg:"成功"` |
| `result` 键 | `type`、`messages`、`timestamp`、`display_state`、`turn_id`、`next_cursor`、`session_settings` |
| `session_settings` | `{"model":{"model_id":"auto","thinking_level":"","context_window":0},"economy_mode":""}` |
| 模型数组 / 列表 | 无 |

结论：**没有模型列表接口**。模型目录只能手工枚举：`auto`（hy4）、`deepseek-v4.1-flash`、`deepseek-v4-pro`。

### 12.3 候选 id 探测

每次请求 `model:{"model_id":"<候选>"}`，短提示「只回答一个字：好」；成功即 `TURN_MODEL.model_id` 回显且无 `RUN_ERROR`。

| 候选 id | 来源 | HTTP | `TURN_MODEL.model_id` | `response_model_id` | `usage.model_id` / `size` | retcode / 错误 | 积分 / 余额 |
|---|---|---|---|---|---|---|---|
| `deepseek-v4.1-flash` | 文档已实测 | 200 | `deepseek-v4.1-flash` | 空 | `deepseek-v4.1-flash` / 300000 | 无 | 0.04 / 28.91 |
| `deepseek-v4-pro` | 用户指定 | 200 | `deepseek-v4-pro` | 空 | `deepseek-v4-pro` / 300000 | 无 | 6.27 / 22.64 |
| `deepseek-v4.1` | 用户指定 | 200 | 无 | 无 | 无 | 439923 | 0 / 22.64 |
| `deepseek-v4-flash` | 用户指定 | 200 | 无 | 无 | 无 | 439923 | 0 / 22.64 |
| `hy4` | 用户指定 | 200 | 无 | 无 | 无 | 439923 | 0 / 22.64 |
| `hy4-flash` | 用户指定 | 200 | 无 | 无 | 无 | 439923 | 0 / 22.64 |
| `hunyuan-turbos` | 用户指定 | 200 | 无 | 无 | 无 | 439923 | 0 / 22.64 |
| `hunyuan-2.0` | 用户指定 | 200 | 无 | 无 | 无 | 439923 | 0 / 22.64 |
| `hy4-flash-free` | 文档已知 | 本轮未复测（§11 已测 439923） | — | — | — | 439923 | 0 |
| `auto` | 默认值 | 本轮未复测（§11 已测 hy4） | — | — | — | 无 | 0 |

余额变化：28.95 → 28.91（deepseek-v4.1-flash）→ 22.64（deepseek-v4-pro）→ 22.64（6 个候选全部 439923）。6 个候选没有 `TURN_MODEL`、没有 `usage`、`CREDITS` 为 0，本轮实际消耗 0。

`deepseek-v4-pro` 响应细节：`usage.model_id:"deepseek-v4-pro"`、`output_tokens:2`、`input_tokens:38913`、`size:300000`、`CREDITS.points:6`。

### 12.4 provider.models 结论

| id | 显示名（2026-12-16 官方 UI） | limit | capabilities |
|---|---|---|---|
| `hy4-flash-free` | `Hy4 flash Free`（free） | 1000000 / 40000 | reasoning、文本、图片、toolcall = true |
| `deepseek-v4.1-flash` | `DeepSeek V4.1 Flash` | 1000000 / 40000 | reasoning、文本、图片、toolcall = true |
| `deepseek-v4-pro` | `DeepSeek V4 Pro` | 1000000 / 40000 | reasoning、文本、图片、toolcall = true（2026-12-16 实测） |

2026-12-16 复核：三模型 `USAGE_UPDATE.size:1000000`，`hy4` 0 积分、两个 deepseek 按量扣费，工具/图片/流式/非流式实测见 `live-20261216.md`。`deepseek-v4-pro` 的 context 边界与 output 未压测，output 40000 为保守档；没有模型列表接口，只暴露 3 个实测可用 id。
