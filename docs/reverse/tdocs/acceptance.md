# magpie-tdocs 验收表

填表人：主对话。填表日期：2026-12-13。
来源判定：用户提供腾讯文档微信小程序包（1356 文件、11MB、反编译态 JS），按 2.1 归「安装包」一档，作为唯一协议依据。用户明确否决下载桌面端。

| # | 项 | 要求 | 现状 | 来源与证据 |
|---|---|---|---|---|
| 1 | 逆向 | 2.2 表全部有结论，含完整通道清单，未决项列证据与缺口 | 完成。10 个 agentgateway 接口、7 个其它 AI 入口、56 条账号/额度接口；两轮实测关闭 chat、上下文、推理、工具、视频、11007；未决项见 protocol.md §12、account.md §5、quota.md §9 | protocol.md、endpoints.json、account.md、quota.md |
| 2 | 逆向来源与产物 | 按 2.1 选来源；产物入库并被实现引用 | 产物已入库，README「参考」与 reconcile.md 引用 | docs/reverse/tdocs/、README.md |
| 3 | 清单与官网 | 每个 provider 有 id/name/website，name 与官方一致；config 写入 website | 完成：id `tdocs`，name `腾讯文档`，website `https://docs.qq.com`；config 写入 name/website 并保留用户已有 website | package.json:20-25、index.mjs:37-42 |
| 4 | 图标 | 官方来源，https 或 data URI，≤1MB | 完成：官方 PNG `logo_80@3x`，120×120，3893 字节，data URI 5214 字符 | package.json:17、25 |
| 5 | 登录 | 浏览器登录在前；按渠道能力给方式 | 完成并实测：唯一入口 `https://docs.qq.com/desktop`（200，0 跳转），微信扫码 44 秒通过；`DOC_SID`+`SID`+`uid`+`uid_key` 均在；`user_info` retcode=0。受控 Chrome 一次性 profile，`Storage.getCookies`，窗口四路径回收，关窗 3 次 strike。`/login.html`（302 到移动端页）与首页不用 | login.mjs:6、32、87、143；live.md §2、§3 |
| 6 | 并发 | 有接口值或实测阶梯；无依据不写 | 上游无并发字段，不写 maxConcurrency | protocol.md §6、account.md |
| 7 | 首行 | 先判定是否用户可改；不可改且有来源才设置 | 上游 system prompt 在服务端，包内无来源；按「未核实不写」不设置 | protocol.md §6.3 |
| 8 | 模型 | 全量枚举；可调用性实测；能力有声明按声明 | 2026-12-16 经插件 loader 实测三个模型（`live-20261216.md`）：`hy4-flash-free`（Hy4 flash Free，`free:true`，1M/40k，reasoning/image/toolcall 全 true，积分 0）、`deepseek-v4.1-flash`（DeepSeek V4.1 Flash，1M/40k，全 true，有扣费）、`deepseek-v4-pro`（DeepSeek V4 Pro，1M/40k，reasoning/image/toolcall 全 true，有扣费）。三模型流式/非流式文本、64×64 红图（均答红色）、工具（`get_server_time`/`{}`、`finish_reason:"tool_calls"`）均通过；`USAGE_UPDATE.size` 均为 1000000；余额 122.46→118.46（hy4 0、ds41 0.78、pro 3.22）。旧「请求解析器…可用工具」提示词被 deepseek 当注入拒绝，已改「JSON 格式转换器」且不重复用户正文；目录外模型 id 原样发 `model_id`。hy4 上下文边界 1700018 字符通过/1710018 起 439966，输出 39973 tokens 截断，40k 档；pro 上下文边界/输出未压测，取 `size:1000000` 与 40k 保守值。官方 UI 截图与小程序源码核对：小程序无模型目录/能力/限额/免费标记静态表（只有埋点 modelId/ASR model type）；显示名取官方 UI | live2.md §3.1、§10、§11、§12；live-20261216.md；插件链路实测；src/chat.mjs、src/models.mjs |
| 9 | 额度 | 每个单位一个窗口；按 8.2 判定表 | 实测：任务池 60.00（20.00 将过期）、会员池 0、扩容包 0、Buddy One 未绑定、合并口径关闭。有发放量输出 amount/limit/used 与 marker；无发放量非零余额只出余额窗口；不伪造 used | live.md §4；quota.mjs:3-87 |
| 10 | 订阅 | plan 来自真实接口 | 实测 `vip_level=1`（免费版）。官方名：1 免费版、2 文档会员、3 文档超级会员、4 文档超级会员Plus、5 不可用（包内文案实证）。`vip.vip_level` 与 `vipcenter` 为准，`vip_info.vip_level` 为 0 不用 | live.md §4；quota.md §3.1；quota.mjs:9-16 |
| 11 | 原生对齐 | 14 节 11 维全部有结论 | 完成：11 维表，结论用 已对齐/不适用/宿主限制/未对齐；传输层、流式输出、会话生命周期为已对齐（实测） | docs/parity.md |
| 12 | 性能 | 有分段基线，本地开销有数字 | 完成：导入 16.4ms、构造 0.29ms、models 0.37µs、40 条 prompt 3.54µs、SSE 106.4MB/s、额度 1.05µs；主对话另测 1000 帧 1.75ms、40 轮拼接 0.27ms。上游分段未实测 | docs/parity.md「本地开销」 |
| 13 | 代码 | 渠道名/官网/首行/图标只在清单；无死代码；对账表 | 完成：渠道名/官网/图标/首行只在清单；删除未用端点常量与未用导出；reconcile 24 条 | reconcile.md；scripts/check.mjs |
| 14 | 测试 | 单元 + check + 冒烟全过 | 完成：`node --test` 115 项、`node scripts/check.mjs` 169 项、`node -e import`、假 fetch 冒烟全过 | tests/、scripts/check.mjs |
| 15 | 属性测试 | 每个已修 bug 一条不变量，随机 ≥500 例 | 完成：8 条不变量，各 600 例 | tests/property.test.mjs |
| 16 | 交付 | worktree 改，沙箱测，无未跟踪文件；README/CHANGELOG/docs | 完成：worktree `impl` 合并回主树；README 固定章节、CHANGELOG 0.1.0、parity/reconcile/audit 齐全。未推送（用户未要求） | 主树提交、README.md、CHANGELOG.md |
| 17 | 多账号与回退 | 导入枚举全部账号；状态码原样；200+业务错误转码 | 单渠道无文件导入；浏览器登录可多账号，`accountId` 用 nick、`uid` 用 tinyid。实测 12100→401+expired、11510→404、11607→400、11007→400 原文、439923→404、439966→400；439902→401 expired、439903→403、439904→502、439905→400、439906→429、439907→402 kept 按客户端码表实现并保留原文；非 2xx 原样透传；裸 401 不加头 | http.mjs:5-36、151-200 |
| 18 | 分工 | 写码与逆向都由子智能体完成 | 逆向 A/B、实测 D/H、实现 E、审计 F 全部子代理；主对话只验收与文档 | — |
| 19 | 导出账号 | provider ≤ 4 个时每家 1 个导出按钮 | 完成：单 provider 1 个按钮；文件 `magpie-tdocs-accounts-<时间戳>.json`，0600，消息含路径与凭据提示 | export-accounts.mjs:100-143 |

## 待实测项（2026-12-13 第二轮实测后）

已关闭：chat 成功路径、SSE 真实帧、上下文复用、`threadId=runtime_id`、推理、服务端工具、视频生成拒绝、11007 修复。

仍未实测：

1. ~~图片是否真正读取像素~~：已实测支持（httpbin PNG 正确识别；data URI 需先上传）。
2. ~~附件 online_doc~~：已实测支持（get_content 工具）；宿主不传文件字节，插件无法构造。
3. ~~cancel~~：已实测，返回 retcode 0，72 字内截断。
4. ~~history/readstream~~：已实测；已完成 thread 的 readstream 回放历史 + HISTORY_END；进行中 run 的增量 cursor 未测。
5. ~~单轮积分成本~~：实测 0 点（hy4-flash-free）；余额 60.00→96.94 来自任务积分。
6. ~~视频输入~~：已实测支持（XML + 服务端工具链）；插件只在文本里内联 URL，不单独实现。
7. ~~439902–439907~~：2026-12-16 按 `captures/error-codes.json` 客户端码表映射（439902→401 expired、439903→403、439904→502、439905→400、439906→429、439907→402 kept）；真实账号未触发这些码，实测到的是 12100/11510/11607/11007/439923/439966。
8. ~~agent tools 原生接受度~~：已实测不接受；改用提示词模拟并验证往返。

## 纠正台账（2026-12-13）

| 编号 | 错误原话 | 正确结论 | 铁证 | 报告落点 | 文档已改 | 代码已改 | 状态 |
|---|---|---|---|---|---|---|---|
| C1 | 「CSRF 只对 `/cgi-bin/` 与 `/online_docs_cgi/` 生效」 | `/api/v6/agentgateway/*` 同样校验 TOK/xsrf，不匹配返回 200+11007 | live.md §5；网页 bundle `y(e)` 读 TOK | account.md §2.2 | 是 | 是（http.mjs TOK 单值三处同值） | 已关闭 |
| C2 | 「TOK 由客户端随机生成」 | PC 网页 TOK 是服务端下发的 16 位 hex，插件优先用 cookie 值；无值才随机 | live.md §2.2 Set-Cookie、§5 | protocol.md §2.2、§10.3、account.md §2.2 | 是 | 是（http.mjs xsrfOfCookie 优先） | 已关闭 |
| C3 | 「tux-meter-sdk 是混元计量」 | 是 TUX 问卷/触达 SDK，与积分、模型无关 | protocol.md §11 | protocol.md §11 | 是 | 不涉及 | 已关闭 |
| C4 | 「user_info 完整键集未决」 | 实测 44 键，含 `uid` | live.md §4、captures/live-user-info.json | account.md §3.1、§5 | 是 | 不涉及 | 已关闭 |
| C5 | 「vip_info.vip_level 可作为套餐等级」 | `vip.vip_level` 与 `vipcenter` 为准；`vip_info.vip_level` 实测为 0，不用 | live.md §4 | account.md §3.1 | 是 | 是（quota.mjs planFromUserInfoAndVipCenter） | 已关闭 |
| C6 | 「PC cookie 复用对 agentgateway 已证实」 | 已实测证实（第二轮 6 轮 chat 全部 200+SSE） | live2.md §2、§3 | live.md D7、protocol.md §10.2 | 是 | 不涉及 | 已关闭 |
| C7 | 「工具不支持，toolcall 写 false」 | 原生 tools 实测被上游拒绝，改为请求解析器模拟；经插件链路实测 tool_calls 与工具往返通过 | protocol.md §14.4；0.1.1 实测 | README、parity、reconcile #24 | 是 | 是（chat.mjs 请求解析器 + request_id） | 已实测 |

## 任务与签到实测（2026-12-14）

| 项 | 结果 |
|---|---|
| 接口 | `GET /api/v6/promotion/ai-task/list`、`POST /v2/vipcenter/aitoken/ack`；无任务上报接口，服务端按真实 AI 行为判定 |
| 任务状态 | 实测账号：问答、解析文档、每日登录已完成；生成 PPT 未完成 |
| 自动执行 | 插件 `runTasks` 真实跑通：task 3 生成 PPT 用 173458ms 完成，`earned 40`，`todayEarned` 20→60 |
| 实现 | `auth.checkin` 每日自动跑；卡片动作「立即做任务」手动触发；未知 task_id 跳过；单任务失败不中断 |
| 超时 | PPT 任务 300 秒；其余 120 秒 |
| 测试 | `tests/tasks.test.mjs` 7 项，全套 126 项通过 |

## 2026-12-16 三模型复核

| 项 | 结果 |
|---|---|
| 模型与免费 | `hy4-flash-free`（Hy4 flash Free，free）全部 0 积分；`deepseek-v4.1-flash`、`deepseek-v4-pro` 按量扣费，显示名取官方 UI |
| 可用性 | 三模型流式/非流式文本 200，返回 `model` 为请求 id；pro 文本未输出 reasoning，但红图轮返回 reasoning 1103 字 |
| 工具 | 新「JSON 格式转换器」提示词三模型流式/非流式均 `get_server_time` / `{}` / `finish_reason:"tool_calls"`；旧提示词被 deepseek 判注入拒绝 |
| 图片 | 64×64 红图 data URL 上传后三模型均答「红色」 |
| 上下文/限额 | 三模型 `USAGE_UPDATE.size:1000000`；hy4/deepseek-v4.1 边界实测 1M；pro 与输出上限未压测，输出 40000 为保守档 |
| 计费 | 任务积分 122.46→118.46（hy4 0、ds41 0.78、pro 3.22），证据 `live-20261216.md`、`captures/live-20261216-summary.json` |
| 错误映射 | 439923→404、439966→400、439902→401 expired、439903→403、439905→400、439906→429、439907→402 kept、439904→502；未知模型原样发上游 |
