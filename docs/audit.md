# 腾讯文档插件审计

审计日期：2026-12-13。
审计对象：`D:\AI\magpie\magpie-tdocs\.agents\worktrees\model-catalog`。
审计依据：`docs/reverse/tdocs/` 的 protocol.md、account.md、quota.md、live.md、live-20261216.md、acceptance.md、endpoints.json、endpoints-account.json、captures/；`D:\AI\magpie\magpie-notion\` 同机插件骨架；本机 magpie 0.1.6343；`magpie-plugin-dev` skill。

增量复核：2026-12-16（`docs/reverse/tdocs/live-20261216.md`）。模型显示名/free/limit/能力、工具提示词、目录外模型透传、4399xx 错误映射已更新，见下文第 20–25 条修复与剩余风险。

## 一、19 项验收表逐项核对

| # | 审计项 | 结论 | 证据（文件:行号） | 处理 |
|---|---|---|---|---|
| 1 | 逆向：通道清单、字段结论、未决项 | 满足 | `docs/reverse/tdocs/protocol.md:40-44`（10 个 agentgateway 接口、7 个其它 AI 入口）；`endpoints-account.json:1`（56 条账号/额度接口）；未决项见 protocol.md §12 | 未改逆向产物 |
| 2 | 逆向来源与产物入库并被实现引用 | 满足 | `README.md:47-49`；`docs/reverse/tdocs/reconcile.md:3` | 本轮补 README 引用 |
| 3 | 清单：id/name/website/icon，config 写入 website | 满足 | `package.json:20-25`；`index.mjs:37-42`；`src/manifest.mjs:5-13` | 修正 config 覆盖用户 website 的问题，改为 `||=` |
| 4 | 图标：官方来源、https 或 data URI、≤1MB | 满足 | `package.json:17`、`:25`；解码 3893 字节、120×120 PNG；来源 `live.md` 与小程序 CDN | 无 |
| 5 | 登录：唯一入口、一次性 profile、四路径回收、3 次 strike、不冒充 keyless | 满足 | `src/login.mjs:6`（唯一入口）；`:10-12`（600 秒、3 次、1000ms）；`:87-136`（轮询与关窗）；`:107`、`:112`（strike）；`:143-189`（try/finally 回收）；`:152`（一次性 profile 前缀）；`live.md:15-18`（扫码登录实测） | 轮询从 1500ms 改为 1000ms；profile 前缀改为由清单 provider id 派生 |
| 6 | 并发：有依据才写 | 满足 | `package.json` 无 `maxConcurrency`；`scripts/check.mjs:34` 断言 | 无 |
| 7 | 首行：先判定是否用户可改 | 满足 | `package.json:37-39` `systemPrompt.source` 写「未核实；服务端人设，小程序包内无提示词来源」；protocol.md §6.3 | 无 |
| 8 | 模型：对象、键是 id、多入口、limit、能力按实测 | 满足（2026-12-16 插件链路实测） | `src/models.mjs:1-35`；`scripts/check.mjs:97-120`；`live-20261216.md` | 0.1.12 修正显示名/free/limit/能力：Hy4 flash Free（free、1M、40k）、DeepSeek V4.1 Flash（1M、40k）、DeepSeek V4 Pro（1M、40k，reasoning/image/toolcall 均 true）；三个模型流式/非流式/工具/图片实测 |
| 9 | 额度：白名单字段、无余额不输出空窗口、不伪造 used、balance/balanceText | 满足 | `src/quota.mjs:1-87`；`live.md:169-207`（实测任务池 60.00、会员/扩容包 0、合并口径关闭）；`src/quota.mjs:44-53`（used 由发放量与剩余反推） | 修复 0 剩余但有发放量时不输出条、加 marker、加 unit、合并口径按 available 判定、千分位归一 |
| 10 | 订阅：plan 来自真实接口 | 满足 | `src/quota.mjs:9-16`、`:94-110`；`live.md:156-165`（`vip_level=1`） | 套餐名改为官方文案：免费版、文档会员、文档超级会员、文档超级会员Plus、不可用 |
| 11 | 原生对齐：11 维 | 满足 | `docs/parity.md:7-17`（11 维，四值 已对齐/不适用/宿主限制/未对齐，每行带协议章节） | 本轮重写 parity |
| 12 | 性能：分段基线、本地开销数字 | 满足 | `docs/parity.md:32-40`（导入 16.4 ms、构造 0.29 ms、models 0.37 µs、40 条 prompt 3.54 µs、SSE 106.4 MB/s、额度 1.05 µs）；上游分段未实测 | 本轮实测并写入 |
| 13 | 代码：渠道名/官网/首行/图标只在清单、无死代码、对账表 | 满足 | `src/manifest.mjs:5-13`；`src/config.mjs:1-9`；`docs/reverse/tdocs/reconcile.md:5-31`（23 条） | 删除未用端点常量、未用导出；登录域名/会话头/模型 id 改为清单派生 |
| 14 | 测试：单元 + check + 冒烟全过 | 满足 | 2026-12-16：`node --test` 133 项通过；`node scripts/check.mjs` 183 项通过；假 fetch 冒烟通过 | 补未知模型、提示词、错误码与模型目录用例 |
| 15 | 属性测试：每个已修 bug 一条不变量，≥500 例 | 满足 | `tests/property.test.mjs` 共 9 条不变量，各 600 例 | 新增未知模型透传与提示词不重复用户文本 |
| 16 | 交付：worktree 改、沙箱测、无未跟踪文件、文档齐全 | 满足 | 本 worktree；`git status --short` 无 `??`；README/CHANGELOG/parity/reconcile/audit | 本轮提交 worktree |
| 17 | 多账号与回退：状态码原样、200+业务转码 | 满足 | `src/http.mjs:5-36`、`:176-205`；`src/chat.mjs:656-670`；`index.mjs:96-124` | 0.1.12 补齐 439902→401 expired、439903→403、439904→502、439905→400、439906→429、439907→402 kept、439923→404、439966→400；未知模型原样发上游；裸 401 不加头；非 2xx 原对象透传 |
| 18 | 分工：写码与逆向由子智能体完成 | 满足 | 逆向 A/B/C/D 记录见 acceptance.md 第 18 行；本轮由独立审计员复核 | 无 |
| 19 | 导出账号：按钮、文件名、0600、消息、无账号提示 | 满足 | `index.mjs:29-32`、`:110-112`；`src/export-accounts.mjs:5-16`、`:100-143`、`:119`（文件名 `magpie-tdocs-accounts-<时间戳>.json`） | 恢复与 magpie-notion 字节一致的共享模块，文件名带 provider id |

## 二、代码规则

| 项 | 结论 | 证据 | 处理 |
|---|---|---|---|
| 无注释 | 满足 | `scripts/check.mjs:122-135` 全 src/index 扫描；tests/scripts 人工扫描只命中正则字面量 | 无 |
| 命名自解释 | 满足 | 函数名均为动作+对象，如 `balanceWindowOf`、`requestCancel`、`poolWindowOf` | 无 |
| 死代码 | 满足 | 删除 `PATHS.READSTREAM/RUNTIMES/HISTORY`；删除 `openTurnWithRetry`、`isRetryableTurn`、`forgetThread`、`isRetryableThreadError`、`UNSUPPORTED_PART_TYPES` | 已删 |
| 重复实现 | 满足 | 聊天、登录、SSE、额度、错误映射各一处；`sleep` 在 login 与共享 browser-runtime 各一份，未导出合并 | 保留，见剩余风险 |
| 未使用导出 | 满足 | 本仓模块只保留被入口/测试引用的导出；`browser-runtime.mjs` 与 `export-accounts.mjs` 的未用导出是跨插件共享 API，按 4.6.2 保持字节一致 | 不裁剪共享模块 |

## 三、渠道元数据唯一来源

在 `index.mjs`、`src/`、`scripts/check.mjs` 搜索「腾讯文档」「docs.qq.com」「tdocs」：

| 位置 | 命中 | 判定 |
|---|---|---|
| `package.json:16-25` | 渠道名、官网、api、UA、图标 | 允许，唯一来源 |
| `src/manifest.mjs:5-13` | 从清单读取，`SESSION_HEADER` 由 provider id 派生 | 允许 |
| `src/login.mjs:6`、`:27-44` | 登录 URL、cookie 域由 `BASE_URL` 派生 | 本轮修复：不再写死 `docs.qq.com`/`qq.com` |
| `src/models.mjs:1` | 模型 id 是上游实际 `response_model_id` | 0.1.2 修复：改用 `hy4-flash-free`，不再由 provider id 派生 |
| `index.mjs:26` | 插件函数名 `TdocsPlugin` | 标识符，check 要求以 `Plugin` 结尾；不参与请求 |
| `scripts/check.mjs:46-48` | 断言 provider id 与键一致 | 验证脚本，允许 |
| 测试与文档 | 断言与说明 | 允许 |

`scripts/check.mjs:128` 新增「源码不写死官网域名」断言，防止回归。

## 四、错误文案审计

| 文案 | 位置 | 分类 |
|---|---|---|
| 439902/439903/439904/439905/439906/439907/439923/439966 八条中文 | `src/http.mjs:20-31` | 上游原文（protocol.md §4.6，`74.js:3914-3919`；439923/439966 见 live2 §11/§10） |
| 11007「非法请求」 | `src/http.mjs:21`、`src/chat.mjs:365` | 上游原文（live.md §7） |
| 「服务暂时不可用,请稍后重试」 | `src/chat.mjs:184` | 上游客户端文案（protocol.md §4.6，`74.js:18722-18745`） |
| 「登录状态不可用，请重新登录（本地策略）」「未登录（本地策略）」 | `index.mjs:84`、`:87` | 本地策略 |
| 「只支持 chat/completions（本地策略）」「请求体不是 JSON（本地策略）」 | `index.mjs:65`、`:71` | 本地策略 |
| 只发文本、无用户消息、空事件流、60 秒无数据、JSON 非事件流 | `src/chat.mjs:14-16`、`:251`、`:379` | 本地策略（60 秒依据 protocol.md §1.4） |
| 「请求已取消（本地策略）」「上游返回的不是 JSON（本地策略）」 | `src/http.mjs:111`、`:174` | 本地策略 |
| 「腾讯文档 返回 HTTP N：上游原文前 300 字符」 | `src/http.mjs:168-169` | 上游原文片段 + 本地前缀 |
| 「retcode N」「retcode N：上游 msg」 | `src/http.mjs:136`、`:142` | 本地诊断，含上游字段 |
| 「额度接口没有 result（本地策略）」 | `src/quota.mjs:70` | 本地策略 |
| 会员积分/扩容包积分/任务积分/Buddy One 积分 | `src/quota.mjs:3-6`、`:61` | 上游文案（quota.md §1.2；`deps/4.js:1844/1837/1861`） |
| 免费版/文档会员/文档超级会员/文档超级会员Plus/不可用 | `src/quota.mjs:9-16` | 上游枚举名（quota.md §3.1；`deps/18.js:9291`） |
| 登录取消/关窗/超时/未找到浏览器/启动失败/无 cookie/无账号 id | `src/login.mjs:100`、`:107`、`:112`、`:135`、`:145`、`:156`、`:166`、`:170` | 本地策略（关窗文案由 skill 6.2 固定） |
| 导出按钮、确认、凭据提示、ACL 提示、无可导出账号、未知动作、导出失败 | `src/export-accounts.mjs:7-16`、`:138`、`:143` | 本地策略 |
| 共享 browser-runtime 的 CDP/端口/页面错误 | `src/browser-runtime.mjs:267`、`:288`、`:461`、`:464`、`:609` | 本地诊断 |

推断项：无。所有用户可见错误只有「上游原文」与「本地策略」两类。

## 五、本地拦截审计

| 位置 | 行为 | 证据 | 判定 |
|---|---|---|---|
| `src/chat.mjs:13`、`:244-269` | 上游 60 秒无数据 → 504 | protocol.md:93（`74.js:15333-15340`，客户端 60 秒空闲 abort） | 保留，文案标「本地策略」 |
| `src/http.mjs:111` | AbortError → 499 | 无上游状态；本地取消映射，文案标「本地策略」；同机 notion 同约定（`magpie-notion/src/http.mjs:45`） | 保留，记入风险 |
| `src/http.mjs:168` | 非 2xx 原文截取前 300 字符 | skill 6.6 第 10 条要求保留原文片段 | 保留 |
| 已删除 | 439902/439903 清 thread 后重试一次 | 逆向产物无客户端重试证据；`74.js` 只展示错误 | 本轮删除 |
| 已删除 | `cancel` 的 5 秒本地超时、`user_info` 的 15 秒本地超时 | skill 11.3 第 13 条：不设上游调用本地超时，只跟随宿主 signal | 本轮删除 |
| `index.mjs:64-66` | 非 chat/completions 路径 404 | loader 只承载宿主 chat 请求；本地路由约束 | 保留，文案标本地策略 |
| `src/chat.mjs:14`、`:67-73` | 非 text part → 400 | 附件通道未实现；本地策略，已写明 | 保留；本轮不再静默丢弃未知 part |
| 255 字符截断 | 未发现 | 全仓无 255 | 无 |
| 冷却、限速、风控、保号 | 未发现 | 全仓无相关代码与文案 | 无 |

## 六、逆向对账抽查

2026-12-13 审计时 `docs/reverse/tdocs/reconcile.md` 共 23 条结论、45 个 `文件:行号` 锚点；2026-12-16 增量复核后共 27 条（新增 34–37）并更新锚点。下表为 2026-12-13 抽查记录，当前以 `reconcile.md` 为准：

| 对账行 | 锚点 | 命中内容 |
|---|---|---|
| 1 | `src/config.mjs:4` | `CHAT: .../agentgateway/chat` |
| 2 | `src/chat.mjs:337` | `chatBodyOf` |
| 3 | `src/chat.mjs:108` | `createSseParser` |
| 4 | `src/chat.mjs:13` | `IDLE_TIMEOUT_MS = 60000` |
| 6 | `src/http.mjs:132` | `businessErrorOf` |
| 8 | `src/http.mjs:66` | `buildCookieHeader` |
| 9 | `src/login.mjs:44` | `preferredTokOf` |
| 10 | `src/login.mjs:74` | `credentialOfCookies` |
| 11 | `src/chat.mjs:567` | 有 thread 时只发最后一条 user |
| 12 | `src/chat.mjs:391` | `threadOfSession` |
| 14 | `src/chat.mjs:472` | `cancelThread` |
| 18 | `src/chat.mjs:73` | 非 text part 400 |
| 19 | `src/login.mjs:87` | `waitForLoginCookies` |
| 21 | `src/quota.mjs:68` | `quotaWindowsOf` |
| 22 | `src/quota.mjs:9` | `PLAN_BY_VIP_LEVEL` |

三条「不一致」条目复核：

| 对账行 | 处理理由 | 判定 |
|---|---|---|
| 15 断线续读 | 宿主重试按新一轮发请求，插件用同一 session 继续 thread；`readstream`/`history` 端点常量已删除 | 理由成立 |
| 17 feedback / X-Trace-Id | 宿主不展示反馈入口；插件不读该响应头 | 理由成立 |
| 18 附件 | 宿主 Chat 协议把文件拍平；在线文档与模板通道未实现；插件只发文本并明确报 400 | 理由成立，能力缺口保留 |

部分一致条目 1、11、12 的理由分别为：chat 成功路径被 11007 阻断未实测；首轮把宿主 system/历史拼进 user 文本；会话管理不实现。均有文档落点。

## 七、四道验证

| 命令 | 结果 |
|---|---|
| `node --test` | 133 项通过，0 失败（2026-12-16） |
| `node scripts/check.mjs` | 通过 183 · 失败 0（2026-12-16） |
| `node -e "import('./index.mjs').then(...)"` | `default: function`、`_internal: object` |
| 假 fetch 冒烟 | 上游路径 `/api/v6/agentgateway/chat`、`thread_id=""`、`text="冒烟"`、`channel="home"`；返回 4 帧，含 `delta.content`、`delta.reasoning_content`、`finish_reason:"stop"`、`data: [DONE]` |
| `sha256sum src/browser-runtime.mjs` | `87d7d1eb…f93305`，与 `magpie-notion/src/browser-runtime.mjs` 一致 |
| `sha256sum src/export-accounts.mjs` | `590ed7d8…20a0f2`，与 `magpie-notion/src/export-accounts.mjs` 一致 |

## 八、文档时效

| 文档 | 检查 | 结论 |
|---|---|---|
| README | 能力、使用、模型与计费、已知限制、许可齐全；32 行 ≤40；引用逆向产物 | 满足 |
| CHANGELOG | 0.1.12 每版 ≤60 行；写改了什么与验证 | 满足 |
| parity.md | 11 维；四值；45 行 ≤45；每行带协议章节 | 满足 |
| reconcile.md | 27 条（含 2026-12-16 增量）；覆盖聊天、登录、额度、套餐、错误、附件、模型、工具与会话管理 | 满足 |
| acceptance.md | 19 行 + 2026-12-16 三模型复核；未实测项已列出 | 满足 |

## 九、共享模块

| 文件 | 对比 | 结果 |
|---|---|---|
| `src/browser-runtime.mjs` | 与 `magpie-notion/src/browser-runtime.mjs` | sha256 一致 |
| `src/export-accounts.mjs` | 与 `magpie-notion/src/export-accounts.mjs` | sha256 一致（本轮恢复） |
| `src/quota.mjs` | 渠道字段与窗口规则不同 | 按 4.6.2 只要求共享窗口校验规则；本渠道无共享校验器 |
| `scripts/check.mjs` | 仓库名、provider id、协议断言不同 | 通用项一致，仓库特定断言保留 |

## 十、属性测试

| 不变量 | 对应已修 bug | 例数 |
|---|---|---|
| cookie 串经 `buildCookieHeader` 后 TOK 恰好一次且等于入参 | 11007 双 TOK | 600 |
| `generateXsrf` 始终 8 位小写 hex | TOK 生成格式 | 600 |
| 任意切块方式 SSE 解析结果一致 | 跨块 SSE 截断 | 600 |
| `buildPrompt` 以最后一条 user 结尾并正确判断历史 | prompt 拼接 | 600 |
| 额度窗口按发放量与剩余量判定余额窗口或已用条 | 0 剩余不输出条、used/marker | 600 |
| 合并口径可用且非空才用合并余额 | 合并余额误用 | 600 |
| 已知业务错误码映射到固定 HTTP 状态 | 错误码映射（含 4399xx 与 439923/439966） | 600 |
| 目录外模型 id 原样发上游 | 未知模型被静默回落 auto | 600 |
| 工具提示只出现一次且不重复 user 文本 | 旧提示词重复/注入被 deepseek 拒绝 | 600 |

## 修复清单

| # | 改了什么 | 为什么 |
|---|---|---|
| 1 | 删除 439902/439903 清 thread 重试 | 逆向产物无客户端重试证据；违反「本地拦截必须有证据」 |
| 2 | 删除 `cancel` 5 秒与 `user_info` 15 秒本地超时；登录请求跟随宿主 signal | skill 11.3 第 13 条：上游调用不设本地超时 |
| 3 | 同一轮 cancel 加 `cancelRequested` 守卫 | 宿主中止时 catch 与 finally 会重复发 cancel |
| 4 | 非 2xx 改为原对象透传；仅 401/402 加 `X-Magpie-Sign-In: kept` | 6.6 第 14 条：不缓冲/重建上游响应；裸 401/402 要标 kept |
| 5 | `checkJsonResponse` 非 2xx 401 带 `kept` | 同上 |
| 6 | 额度：有发放量输出 `amount/limit/used` 并在 `used>0` 时加 `marker`；无发放量非零余额输出 `balance/balanceText/unit`；千分位与 K/M 归一；合并余额按 `combinedBalanceAvailable` 判定 | 8.2 判定表、8.4 第 7/12/13 条 |
| 7 | 套餐名改为官方枚举：免费版、文档会员、文档超级会员、文档超级会员Plus、不可用 | 上游 `vip_level` 枚举与官方文案（quota.md §3.1） |
| 8 | 登录域名、cookie 父域、profile 前缀、会话头、模型 id 全部由清单派生 | 渠道元数据唯一来源；代码不写死渠道名与域名 |
| 9 | `config` 写 website 改为 `||=` | 保留用户在 `plugins.json` 已有的 website |
| 10 | 恢复 `export-accounts.mjs` 与 notion 字节一致；文件名改为 `magpie-tdocs-accounts-<时间戳>.json`；使用共享 `withExportAction` | 4.6.2 共享模块字节一致；6.7 第 3 条文件名 |
| 11 | 非 text part 一律 400，不再静默丢弃未知类型 | 1.7：不支持的类型要明确告知 |
| 12 | 删除未使用的 `READSTREAM`/`RUNTIMES`/`HISTORY` 端点常量与未使用导出 | 11.3 第 2 条：删死代码，不留占位 |
| 13 | 登录轮询 1500ms 改 1000ms | 6.2 第 8 条默认 1 秒轮询、约 3 秒判定关窗 |
| 14 | `check.mjs` 增加官网域名断言、README ≤80、README 引用逆向产物、parity 四值与 ≤45；PATHS 改 5 项；行数统计去掉末尾空行 | 防回归；skill 11.4 篇幅 |
| 15 | 同步 README、CHANGELOG、parity、reconcile、acceptance，新增本审计 | 文档与代码同批改 |
| 16 | 请求头补 `user-agent`，值来自清单 `providers.tdocs.userAgent` | 4.2 第 3 条：origin/referer/user-agent 必须发且从清单取 |
| 17 | 0.1.3 增加 `deepseek-v4.1-flash` 条目与 `model:{model_id}` 映射 | 固定模型实测（live2.md §11） |
| 18 | 0.1.4 增加 `deepseek-v4-pro` 条目；记录无模型列表接口与候选探测 | 候选探测；pro 按文本保守能力，余额不足未压测（live2.md §12） |
| 19 | 0.1.5 补测 6 个候选均 439923，模型清单不变 | 候选表见 live2.md §12；0 积分 |
| 20 | 0.1.12 模型显示名改官方 UI：Hy4 flash Free / DeepSeek V4.1 Flash / DeepSeek V4 Pro；hy4 标 `free: true` | 官方 UI 截图 + 插件链路实测 hy4 0 积分、余额不变 |
| 21 | 三个模型 context 统一 1,000,000；pro 能力补 reasoning/image/toolcall=true | 2026-12-16 `USAGE_UPDATE.size:1000000`；pro 红图/工具/推理实测通过 |
| 22 | 工具提示词改 JSON 格式转换器且不重复用户正文 | deepseek 把旧「请求解析器…可用工具」判注入拒绝；新提示三模型流式/非流式 tool_calls 通过 |
| 23 | 目录外模型原样发 `model:{model_id}`；439923→404 | skill 4.4 第 9 条；不再静默回落 auto |
| 24 | 439902–439907、439923、439966 业务码映射 | protocol.md §4.6 客户端码表 + 实测 439923/439966；保留上游原文 |
| 25 | 新增 live-20261216.md / captures/live-20261216-summary.json；测试 133 项、check 183 项 | 真实账号 122.46→118.46 全链路证据 |

## 剩余风险与未实测项

| # | 项 | 说明 |
|---|---|---|
| 1 | chat 成功路径、SSE 真实帧、thread 复用、cancel | 已实测：live2.md §3、§10；cancel 见 live.md 实测记录 |
| 2 | 模型上下文 1,000,000、输出 40,000 | hy4 与 deepseek-v4.1-flash 有 1700018 字符通过、1710018 字符 439966 的实测边界；输出仅 hy4 实测 39973 tokens 截断/300 对象 31607 完整，见 live2.md §10。deepseek-v4-pro 的 context 取 2026-12-16 `USAGE_UPDATE.size:1000000`，边界与输出未压测，能力已于 2026-12-16 实测（live-20261216.md） |
| 3 | 附件通道 | 未实现；图片/文件返回 400（本地策略）；在线文档与模板不实现 |
| 4 | readstream/history/runtimes/artifacts/feedback | 不实现；断线由宿主重试，会话管理不提供 |
| 5 | 导出账号去重与过期跳过 | 共享模块未按 `accountId` 去重、未跳过 `signIn=expired`（skill 6.7 第 6 条）；本轮限定目录，未改共享模块 |
| 6 | Buddy One 同名窗口 | 上游组名重复时可能出现同名窗口；无抓包证据，未做改名 |
| 7 | 499/504 本地状态 | 无上游状态对应；499 为取消映射，504 为 60 秒空闲超时映射，均标本地策略 |
| 8 | 关窗后浏览器进程回收 | 共享 runtime 在 CDP 端口已死时用 `taskkill` 结束启动器 PID；若主进程仍在，可能残留。共享模块字节一致约束下未改 |
| 9 | 真实账号登录 | 本轮未重新扫码；登录成功与 cookie 名沿用 live.md 抓包实证 |
| 11 | 已用尽但有发放量的池 | 客户端隐藏该池；插件按 8.2 判定表第 3 行输出 100% 已用条，parity 标未对齐 |
| 10 | 插件函数名 | `TdocsPlugin` 含 provider id；仅为标识符，不参与请求，check 要求以 `Plugin` 结尾 |
| 12 | 2026-12-16 模型来源 | 小程序包无模型目录/能力/限额/免费标记静态表；显示名/free/1M 取官方 UI 截图，能力与计费取插件链路实测（live-20261216.md） |
| 13 | 439902/439903 等客户端码 | 未在真实账号触发；按 `captures/error-codes.json` 客户端码表映射并保留上游原文，后续实测可复核 |

## 复现命令

```bash
cd "D:/AI/magpie/magpie-tdocs/.agents/worktrees/model-catalog"
node --test
node scripts/check.mjs
node -e "import('./index.mjs').then(m=>console.log(typeof m.default))"
sha256sum src/browser-runtime.mjs "D:/AI/magpie/magpie-notion/src/browser-runtime.mjs"
sha256sum src/export-accounts.mjs "D:/AI/magpie/magpie-notion/src/export-accounts.mjs"
```
