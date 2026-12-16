# 腾讯文档 AI 原生行为对齐

结论只有四值：已对齐 / 不适用 / 宿主限制 / 未对齐。2026-12-16 实测（`live-20261216.md`）：三个模型流式/非流式、工具、图片、计费与错误码复核通过；传输层、流式输出、会话生命周期三条均已一致（实测）。

| 维度 | 上游行为 | 插件行为 | 结论 |
|---|---|---|---|
| 会话生命周期 | 服务端 thread 保存上下文（protocol.md §5.1、§5.2）；首轮 `thread_id` 空串，`RUN_STARTED.threadId` 返回新 id | 宿主 `x-tdocs-session` → 进程内 thread_id；首轮完整 prompt，后续只发最后一条 user | 已对齐（实测：live2-chat-context.sse.txt，2026-12-13） |
| 流式中发消息 | 客户端状态只有 ready / generating / restoring（protocol.md §4.7） | 宿主并发请求各开一轮；插件不做队列或中断合并 | 宿主限制：宿主不传流式中控制 |
| 会话标题 | 首轮后服务端生成标题（protocol.md §5.2），客户端刷新会话列表 | 插件不实现标题 | 不适用：宿主不管标题 |
| 历史与上下文 | 服务端 thread 保存历史（protocol.md §5.1、§5.3）；断线走 history + readstream 续读 | 只靠 thread；不保存历史，不接 readstream | 未对齐：断线不续读，宿主重试当新一轮 |
| 附件 | 在线文档、模板、图片、微信文件（protocol.md §8.1）；小程序本地文件上传已下线 | 图片转 `<docs-ai-image>` 内联（http(s) 直接内联，data URL 先上传）；文件、在线文档、模板返回 400 | 未对齐：仅图片 |
| thinking | `REASONING_MESSAGE_CONTENT` / `CHUNK` 增量（protocol.md §4.2） | 转 `delta.reasoning_content` | 已对齐（实测：live2-chat-reasoning.sse.txt，2026-12-13） |
| 用量上报 | `CUSTOM USAGE_UPDATE` 下发 `input_tokens`/`output_tokens`/`cached_read_tokens`（protocol.md §4.3，live2 实测） | 流式 finish 后追加 usage chunk（`choices: []`）；非流式带 `usage`；缓存读映射 `prompt_tokens_details.cached_tokens`；无事件为 0 | 已对齐（实测） |
| 每日任务 | `GET /api/v6/promotion/ai-task/list` 给 `task_groups`、`status=2` 完成、`today_task_earned_points`；无完成上报接口（tasks.md） | `auth.checkin` 完成未做任务（2 问候、3 PPT、4 建文档后总结、未知跳过），再拉列表并 ack；`run-tasks` 卡片动作 | 已对齐（实现，真实账号未复测） |
| 模型目录 | 客户端不传 model；服务端接受 `{model_id}`（protocol.md §6.1）；没有模型列表接口；`auto`→`hy4-flash-free`，`deepseek-v4.1-flash`、`deepseek-v4-pro` 可固定 | 三个入口：hy4 发 `auto`，两个 deepseek 发固定 id，目录外 id 原样发 `model_id`；显示名 Hy4 flash Free / DeepSeek V4.1 Flash / DeepSeek V4 Pro，hy4 标 `free`；context 均 1M（pro 仅上游 size 字段，未压测） | 已对齐 |
| 额度 | 三个文档积分池 + Buddy One `creditGroups` + 合并口径（quota.md §1.2、§1.4、§2.1）；客户端隐藏零余额池 | 有发放量输出已用条，否则非零余额窗口；合并余额仅 `combinedBalanceAvailable=true` 时使用 | 未对齐：已用尽但有发放量的池，客户端隐藏，插件按 8.2 输出 100% 已用条 |
| 错误与重试 | 439902–439907（protocol.md §4.6）；439923/439966（实测）；11007；12100/11510/11607（protocol.md §2.5）；HTTP 非 2xx；流内 RUN_ERROR | 12100/439902→401 expired；11510/439923→404；11607/439905/439966→400；439903→403；439906→429；439907→402 kept；439904→502；11007→400 上游原文；HTTP 非 2xx 原样透传（裸 401 无头，401+证据 expired，402 kept，429 保留 Retry-After）；流式首帧 RUN_ERROR 返回真实状态 JSON；不重试 | 已对齐 |
| 会话管理 | runtimes / delete / rename / pin / artifacts / feedback（endpoints.json、protocol.md §3.3–§3.10） | 不实现 | 不适用：宿主不展示会话列表 |
| 未用到的网关方法 | readstream / history / runtimes / artifacts / feedback（protocol.md §3.2、§5.3） | 不实现 | 未对齐：断线续读与会话管理不接 |

## 请求审计

| 请求 | 用途 | 是否使用 | 处置 |
|---|---|---|---|
| `POST /api/v6/agentgateway/chat` | 聊天 | 是 | 每次宿主请求一次；有 thread 时只发最后一条 user |
| `POST /api/v6/agentgateway/cancel` | 取消上游 run | 是 | 宿主断流或取消时发送；同一轮只发一次；无 thread 不发 |
| `POST /v2/vipcenter/aitoken/get-v2` | 积分总览 | 是 | 额度卡片每次读取 |
| `POST /api/vipcenter/info/all` | 套餐等级 | 是 | 与额度并行，失败不影响窗口 |
| `GET /cgi-bin/online_docs/user_info` | 账号名、uid、vip | 是 | 登录校验一次；额度卡片并行读取 |
| readstream / history / runtimes / artifacts / feedback | 续读、历史、会话管理、反馈 | 否 | 不实现 |

## 本地开销

| 段 | 数字 | 方法 |
|---|---|---|
| 模块导入 + 插件构造 | 16.4 ms + 0.29 ms | 动态 `import('./index.mjs')`；`TdocsPlugin({cardActions:true})` |
| `provider.models()` | 0.37 µs/次 | 20000 次平均 |
| `buildPrompt` 40 条消息 | 3.54 µs/次 | 20000 次平均 |
| SSE 解析 | 3.32 ms / 370 KB / 5000 帧（106.4 MB/s） | 单次全量 `push` |
| 额度窗口构造 | 1.05 µs/次 | 20000 次平均 |

上游握手、首 token、流结束：未做分段基线；实测整轮 8.2–23.4 秒（live2-summary.json）。

## 已知限制
- cancel 未实测；附件（文件/在线文档/模板）未测；视频不支持生成；hy4 上下文实测 1700018 字符通过、1710018 字符起 `439966`，取 1000000；deepseek-v4.1-flash 长上下文同测通过，pro 取 `USAGE_UPDATE.size:1000000`（边界未压测）；输出仅 hy4 实测 400 个对象 39973 tokens 截断/300 个对象 31607 完整，取 40000，deepseek 为保守值；deepseek-v4-pro 的 reasoning/image/toolcall 已于 2026-12-16 实测 true；图片三个模型均实测支持；断线不续读；tools 为 JSON 格式转换器话术（旧「请求解析器」被 deepseek 当注入拒绝，新话术三个模型流式/非流式均 tool_calls，protocol.md §14.4），服务端 `TOOL_CALL_*` 忽略。
