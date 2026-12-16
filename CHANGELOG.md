# CHANGELOG

## 0.1.12 — 2026-12-16

- 模型目录按官方 UI 与插件链路实测修正：显示名 `Hy4 flash Free`、`DeepSeek V4.1 Flash`、`DeepSeek V4 Pro`；`hy4-flash-free` 标注 `free: true`（实测全部请求 0 积分、余额不变）；三者 `limit.context` 取 1,000,000（2026-12-16 `USAGE_UPDATE.size:1000000`），`limit.output` 保留 40,000（仅 hy4 实测截断 39,973 tokens，deepseek 为保守值）。
- `deepseek-v4-pro` 能力按实测补齐为 `reasoning` / `input.image` / `toolcall` 全 true；2026-12-16 经插件 loader 实测三个模型流式/非流式文本、64×64 红图（均答红色）与工具调用（均返回 `get_server_time` / `{}`）。
- 工具提示词改为「你是一个 JSON 格式转换器…可选的名称…」且不再重复拼接用户请求；修复 deepseek-v4.1-flash / pro 把旧「请求解析器…可用工具」提示判为注入并拒绝输出 tool_calls 的问题。
- 目录外模型 id 原样发送 `model:{model_id}`（去掉 provider 前缀），不再省略字段回落成 `auto`；439923 映射 404。
- 业务错误码按客户端码表补齐：439902→401 expired、439903→403、439904→502、439905→400、439906→429、439907→402 kept、439923→404、439966→400，保留上游原文。
- 真实账号实测扣费：122.46→118.46（hy4 0，deepseek-v4.1-flash 0.78，deepseek-v4-pro 3.22）；证据见 `docs/reverse/tdocs/live-20261216.md`。
- 验证：`node --test` 133 项通过；`node scripts/check.mjs` 通过 183 项；skill check 17 项通过、0 项失败。

## 0.1.11 — 2026-12-16

- 流式聊天首帧预读：首帧为 `RUN_ERROR` 时返回真实状态 JSON（保留上游状态与文案），不再先返回 200 SSE。
- 非 2xx 原样透传状态、正文与必要头：裸 401 不写 `X-Magpie-Sign-In`，401 仅在正文有登录失效证据时写 `expired`，402 写 `kept`，403/404/429/5xx 不改写并保留 `Retry-After`。
- `tasks` 非 2xx 不再按业务码改写状态；HTTP 200 业务错误仍按语义映射并保留上游原文。
- 模型条目补 `modalities` 与顶层 `tool_call`，保留 `capabilities.input/output` 五模态布尔字段。
- 验证：`npm test` 131 项通过；`node scripts/check.mjs` 通过 178 项；skill check 10 项通过、0 项失败。

## 0.1.10 — 2026-12-15

- 修复宿主把「今日任务已完成」当成未签到、每 30 分钟重问的问题：无待办且 `today_task_earned_points > 0` 时，`checkin` 返回 `outcome:"claimed"`，`credit` 为今日已领积分，宿主记录 claim 后不再 provisional 重试。
- 仅当今日已领为 0、或仍有待办任务时返回 `done`。
- 验证：真实账号返回 `{"outcome":"claimed","credit":20,"message":"今日任务已完成，已领 20 积分（每日 0 点重置）"}`；`node --test` 127 项通过；`scripts/check.mjs` 通过 178 项。

## 0.1.9 — 2026-12-14

签到无待办时给出明确结果。

- `taskResultMessage` 无待办返回「今日任务已完成，已领 X 积分（每日 0 点重置）」；有完成项时附「今日累计 X 积分」。
- `runTasks` 返回值补 `todayEarned` 与 `dailyLimit`。
- `checkin` 的 done/claimed outcome 不变，只改 message。
- 验证：`node --test` 127 项通过；`node scripts/check.mjs` 178 项通过。

## 0.1.8 — 2026-12-14

PPT 任务超时放宽。

- `PPT_TASK_TIMEOUT_MS` 从 180000 改为 300000。真实账号 runTasks 用时 173458ms，旧值只剩约 7 秒余量；服务端稍慢会误判失败。
- 新增测试断言 `PPT_TASK_TIMEOUT_MS >= 300000`。
- 验证：`node --test` 126 项通过；`node scripts/check.mjs` 178 项通过。

## 0.1.7 — 2026-12-14

每日签到与任务自动化。

- 新增 `src/tasks.mjs`：`listTasks` 归一任务组与积分统计；`completeTask` 按 task_id 分派：2 发「你好」、3 生成 5 页 PPT（180 秒）、4 先建在线文档取 `CUSTOM ARTIFACTS` 的 file_id 再发 `online_doc` 总结；未知 task_id 跳过。
- `runTasks`：先列表、逐个完成未完成项、再列表确认、POST ack；返回完成/失败/跳过/新增积分。
- `auth.checkin`：新增积分返回 claimed，无待办返回 done，接口失败抛错；单任务失败不阻断并在 message 列出。
- `auth.action` 新增 `run-tasks`（label 立即做任务，confirm 说明会创建文档或 PPT）；卡片动作同时给导出与做任务。
- 新增 `PATHS.AI_TASK_LIST`、`PATHS.AITOKEN_ACK`。
- 测试：新增 `tests/tasks.test.mjs`，覆盖状态判定、任务分派、未知跳过、单任务失败、checkin 映射、ack、动作 id、无待办。
- 验证：`node --test` 125 项通过；`node scripts/check.mjs` 178 项通过。

## 0.1.6 — 2026-12-13

聊天响应上报 token 用量。

- 解析 `CUSTOM USAGE_UPDATE` 的 `input_tokens`/`output_tokens`/`cached_read_tokens`，映射为 OpenAI `usage`。
- 流式在 `finish_reason` chunk 后追加 usage chunk（`choices: []`）；非流式响应带 `usage`；没有该事件时保持 0。
- 缓存读映射到 `prompt_tokens_details.cached_tokens`。
- 测试：USAGE_UPDATE 解析、流式顺序、非流式 usage、无事件不发、cached 映射。
- 验证：`node --test` 119 项通过；`node scripts/check.mjs` 169 项通过。

## 0.1.5 — 2026-12-13

补测剩余 6 个候选模型，全部不可用；`provider.models` 不变。

- 候选 `deepseek-v4.1`、`deepseek-v4-flash`、`hy4`、`hy4-flash`、`hunyuan-turbos`、`hunyuan-2.0` 全部返回 HTTP 200 + `RUN_ERROR 439923`「所选模型不存在或未开放」，无 `TURN_MODEL`、无 `usage`、0 积分。
- 余额保持 22.64；本轮实际消耗 0。
- 模型清单仍为 `hy4-flash-free`（auto）、`deepseek-v4.1-flash`、`deepseek-v4-pro` 三个；不可用候选不列。
- 文档：README、`docs/reverse/tdocs/live2.md` §12.3 补 6 个候选的逐项结果；测试补不可用候选不在 `provider.models` 的断言。
- 验证：`node --test` 115 项通过；`node scripts/check.mjs` 169 项通过。

## 0.1.4 — 2026-12-13

探测模型目录，新增 `deepseek-v4-pro` 条目。

- 模型列表接口：没有。客户端全包检索 `model_list`、`modelList`、`available_models`、`supported_models`、`model_id`、`model_key` 均 0 命中；agentgateway 只有 chat/readstream/runtimes/runtime*/cancel/history/artifacts/feedback；`runtimes` 项无模型字段，`history` 只有 `session_settings.model.model_id:"auto"`，没有模型数组。
- 候选探测：`deepseek-v4.1-flash` 可用（0.04 积分）；`deepseek-v4-pro` 可用（短请求 6.27 积分，`TURN_MODEL.model_id` 回显，`usage.model_id` 同名，`size:300000`）。余额从 28.95 降到 22.64，低于 24 后停止，`deepseek-v4.1`、`deepseek-v4-flash`、`hy4`、`hy4-flash`、`hunyuan-turbos`、`hunyuan-2.0`、`hy4-flash-free`、`auto` 本轮未测。
- 模型条目：新增 `deepseek-v4-pro`，请求发 `model:{"model_id":"deepseek-v4-pro"}`；只声明文本能力，`reasoning`/`input.image`/`toolcall` 未实测按 false；`limit` 用 `usage.size` 300000 与保守输出 40000，未做长上下文与能力压测。
- 测试：`tests/plugin.test.mjs` 断言三条目；`tests/chat.test.mjs` 断言 pro 与 `tdocs/` 前缀映射；`scripts/check.mjs` 断言 pro 的 id/limit/保守能力。
- 验证：`node --test` 115 项通过；`node scripts/check.mjs` 169 项通过；真实账号经插件 HTTP 链路探测候选，pro 只做了一次短文本请求，未再做 loader 复测以避免继续扣 6.27 积分。

## 0.1.3 — 2026-12-13

新增可固定的 `deepseek-v4.1-flash` 模型条目，默认模型保持 auto。

- 模型：`provider.models` 增加 `deepseek-v4.1-flash`（显示名 `Deepseek-V4.1-Flash`），与 `hy4-flash-free` 两个入口。默认条目发 `/chat` 顶层 `model: {"model_id":"auto"}`；固定条目发 `model: {"model_id":"deepseek-v4.1-flash"}`。未知 model 不加字段，原样交上游。
- 实测：`model` 传字符串返回 `RUN_ERROR 11607 proto syntax error`，必须是消息对象。`model_id`、`model_key`、`response_model_id`、`agent_id`、`agentId`、`channel_id`、`scene`、`task_type`、`contexts[0].params`、runtimes 额外字段、`session_settings` 均不能固定。`model: {"model_id":"hy4-flash-free"}` 返回 `439923 所选模型不存在或未开放`；hy4 只能走 `auto`。
- 会话粘滞：thread 一旦用 deepseek 创建或切换，后续不带 `model` 仍保持 deepseek；发 `auto` 可切回 hy4。插件在两个条目上分别发 `auto` 与 `deepseek-v4.1-flash`，避免切换后粘在旧模型。
- 计费：hy4 短请求 `CREDITS.points=0`；deepseek 短请求 0.04，工具请求 0.07。两条目 `limit` 均为 1000000/40000；deepseek 输出上限未单独实测，沿用同档。
- 文档与测试：README、`docs/reverse/tdocs/live2.md` §11、`protocol.md` §6.1、`reconcile.md`、`parity.md`、`acceptance.md`、`audit.md` 同步；新增 `tests/chat.test.mjs` 的模型字段断言与 `tests/plugin.test.mjs` 的双条目断言。
- 验证：`node --test` 115 项通过；`node scripts/check.mjs` 165 项通过；真实账号经插件 `auth.loader` 复测默认 hy4（上游 `model` 为 auto，0 积分）、固定 deepseek（`TURN_MODEL.model_id` 为 `deepseek-v4.1-flash`，0.04 积分）、未知 model（无 `model` 字段，hy4）、deepseek 工具调用（`finish_reason:"tool_calls"`，0.07 积分）。

## 0.1.2 — 2026-12-13

模型条目改为上游实际模型，补齐限额与能力实测。

- 模型：单入口 id 与显示名改为 `hy4-flash-free`（`TURN_MODEL.response_model_id`；上游 `response_model_name` 为空，按规则用实际 id）。长上下文时上游自动切 `deepseek-v4.1-flash`（`Deepseek-V4.1-Flash`），插件不改写、不报错。
- 限额：`limit.context` 128000→1000000，`limit.output` 16384→40000。实测 1700018 字符 / 966140 input tokens 仍 200；1710018 字符起返回 `RUN_ERROR retcode 439966：对话内容超出模型上限`，边界约 100 万 token。输出实测 400 个对象生成到 39973 tokens / 320 个对象处截断，300 个对象 31607 tokens 完整结束。
- `max_tokens` 不生效：`chatBodyOf` 只发 `thread_id`、`messages`、`contexts`，宿主 `max_tokens` 不转发上游。
- 能力：`reasoning`、`toolcall`、`input.image`、`output.text` 维持 true。httpbin PNG 经 `image_url` 实测回答「猪」，响应 SHA256 与 httpbin `pig_icon.png` 一致；`get_server_time` 经插件链路返回 `finish_reason:"tool_calls"`。
- 文档与测试：README、`docs/parity.md`、`docs/reverse/tdocs/reconcile.md`、`acceptance.md`、`audit.md`、`live2.md` §10 同步；`tests/plugin.test.mjs`、`tests/chat.test.mjs` 与 `scripts/check.mjs` 断言新 id 与 limit。
- 验证：`node --test` 114 项通过；`node scripts/check.mjs` 162 项通过；真实账号经插件 `auth.loader` 复测文本 200、工具 200、视觉 200。

## 0.1.1 — 2026-12-13

修复登录持久化、工具调用安全与错误码误判。

- 登录：`browserLogin` 成功后先 `client.auth.set` 写账号库，再返回成功；宿主重启后账号仍在，不需要重复扫码。新增 `_internal.persistSignInWith` 与对应测试。
- 工具：每次请求生成一次性 `request_id`。只接受整段 JSON 或 `<tool_call>` 标签，且 `request_id` 必须匹配；正文里的 JSON、缺字段、错值、非法 JSON 全部回落文本。用户与工具结果里的字面 `<tool_call>` 在进 prompt 前转义。
- 线程：`thread_id` 按 `uid + session id` 隔离，最多 500 条，超出淘汰最旧；不同账号不复用同一 thread。
- 错误码：只保留实测的 11007/12100/11510/11607 映射；未实测的 4399xx 一律 502 并保留上游原文，不再标 `X-Magpie-Sign-In: expired`。
- 文档：README 写清工具是请求解析器模拟、附件与视频只靠文本 URL/`file_id`、登录立即持久化。
- 验证：`node --test` 114 项通过；`node scripts/check.mjs` 162 项通过；真实账号经插件链路实测文本 200、工具 `finish_reason: tool_calls`。

## 0.1.0 — 2026-12-13

初始版本。

- 新增腾讯文档 AI provider：浏览器登录、agentgateway 聊天、积分额度窗口、账号导出。
- 登录唯一入口 `https://docs.qq.com/desktop`，受控 Chrome 一次性 profile，`Storage.getCookies` 取会话，`user_info` 校验并取账号名。成功、失败、取消、超时四条路径都回收窗口与 profile；关窗判定为端口或 page 目标连续 3 次异常。
- 聊天把 AG-UI 事件流转成 OpenAI SSE：文本与思考增量、`RUN_FINISHED` 结束、`RUN_ERROR` 错误；支持非流式。
- 会话复用按宿主 `x-tdocs-session` 记 `thread_id`；上游 439902/439903 按 401/403 原样返回，不重试；断流调用 cancel，同一轮只发一次。
- 额度卡片读取 `documentIdentity`/`documentPurchased`/`documentTask` 与 Buddy One `creditGroups`。有发放量的池输出已用条并带 `marker`；其余非零余额输出余额窗口；合并余额仅在 `combinedBalanceAvailable=true` 时使用。
- 套餐按 `vip_level` 映射：免费版、文档会员、文档超级会员、文档超级会员Plus、不可用。
- 请求统一带 cookie 与 TOK/xsrf 三处同值；cookie 已有 TOK 时优先复用，多个 TOK 按 `docs.qq.com` > `.qq.com` > 任意 取值并放最前。
- 错误映射：11007 返回 400 并使用上游原文「非法请求」；439902/439904/12100 返回 401 并标记 `X-Magpie-Sign-In: expired`；439903 返回 403；439907 返回 402 并标记 `kept`；11510 `runtime not found` 返回 404；11607 `messages is required` 返回 400；裸 HTTP 401 标记 `kept`；HTTP 非 2xx 保留上游原文前 300 字符。12100/11510/11607 依据 protocol.md §2.5 实测。
- 工具调用改为「请求解析器」话术（protocol.md §14.4 实测）：请求体不发 `tools`/`tool_choice`；prompt 写「把用户请求转换成 JSON，只输出 JSON，不要解释」并附工具列表与用户请求；响应开头的整段 JSON、带前后文字的 JSON 或旧 `<tool_call>` 标签解析成 `delta.tool_calls`（name 须在宿主列表）；`tool_choice: "none"` 不加提示、`"required"` 必须选择一个、指定名称限定该工具；最后一条是 tool 结果时不加提示、不解析；非法 JSON 或名称不在列表回落文本；服务端 `TOOL_CALL_*` 事件忽略。
- 图片：content 数组里的 `image_url`（OpenAI）与 `image`（Anthropic `base64`/`url`）转成 `<docs-ai-image>` 内联；公网 http(s) URL 直接内联，data URI 先 `POST /v1/image/upload`（multipart 字段 `file`）拿 CDN URL；多图按顺序拼接；非图片附件仍返回 400（本地策略）。模型能力改为 `input.image: true`。
- 实测（2026-12-13）：chat 成功路径 6 轮通过，含文本、上下文、推理、工具、图片、视频拒绝；证据 `docs/reverse/tdocs/captures/live2-chat-*.sse.txt`。上游 `TURN_MODEL` 下发 `model_id:"auto"`、`response_model_id:"hy4-flash-free"`，模型由服务端决定；模型条目声明 `reasoning: true`、`toolcall: true`、`input.image: true`。

验证：

- `node --test` 通过，111 项。
- `node scripts/check.mjs` 通过。
- `node -e "import('./index.mjs').then(m=>console.log(typeof m.default))"` 输出 `function`。
- 未实测项：cancel；文件/在线文档/模板附件；视频生成（上游拒绝）；提示词级工具调用的多轮稳定性；模型上下文与输出上限。
