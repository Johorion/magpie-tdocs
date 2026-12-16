# 腾讯文档微信小程序逆向：AI 额度、积分与套餐

逆向对象：`<微信小程序缓存>/腾讯文档`
版本线索：`deps/37.js:508` 上报 `web_version: "20261210-1414-docs-production"`、`codeVersion: "20261210-1414-docs-production"`。
证据等级：反编译实证（文件:行号）/ 抓包实证 / 配置实证 / 推断 / 未决。本包内没有抓包文件，本轮没有抓包实证。

---

## 0. 结论速览

| 问题 | 结论 | 证据等级 |
|---|---|---|
| AI 助手额度单位 | 积分（points）。界面与文案统一用「积分」；底层积分池字段带 `capacityUnit`，取值可为 `credits` | 反编译实证 `deps/4.js:1824-1866`、`packages/miniapp-home/home-v2/home-v2.js:6994-7002` |
| 读额度总览的接口 | `POST /v2/vipcenter/aitoken/get-v2`，body `{}` | 反编译实证 `packages/miniapp-home/home-v2/home-v2.js:137` |
| 额度池 | 文档积分（会员积分/扩容包积分/任务积分）+ Buddy One 积分（跨产品），另有合并口径 | 反编译实证 `packages/miniapp-home/home-v2/home-v2.js:7065-7066`、`deps/4.js:1836-1859` |
| 会员积分周期 | 每月按会员等级补满/重置；界面常量 超级会员 500、超级会员Plus 1200 | 反编译实证 `packages/miniapp-home/home-v2/home-v2.js:8377-8379`、`deps/4.js:1845-1846` |
| 免费用户有没有 AI 额度 | 没有「会员积分」池；只能靠任务积分、购买/扩容包、Buddy One 积分。AI 不禁用，额度不足时走付费引导 | 反编译实证 `packages/miniapp-home/home-v2/home-v2.js:7065`、`packages/miniapp-home/deps/74.js:18455-18509` |
| AI 是否要求会员 | 客户端没有「必须会员才能用」的判断；只有服务端返回 `retcode 439907`（积分不足）后的分层引导 | 反编译实证 `packages/miniapp-home/deps/74.js:18521`、`packages/miniapp-home/deps/74.js:18709` |
| 每日次数上限 | 未找到。AI 走积分制，不按次数；「次数」文案只出现在别的权益（封面设置、功能权益） | 未找到（检索范围见 §8） |
| 套餐等级字段 | `vip_level`：1 NONE / 2 NORMAL / 3 SUPER / 4 PLUS / 5 Unavailable | 反编译实证 `deps/18.js:9291` |
| 套餐等级接口 | `GET /api/vipcenter/info/all` 的 `result.all`；`POST /api/personalize/owner/viplevel` 给文档所有者等级 | 反编译实证 `deps/18.js:10901`、`deps/18.js:398` |
| TUX Meter SDK 的用途 | 问卷/触达（survey），**不是** AI 计量。原线索「混元计量 SDK」错误 | 反编译实证 `packages/miniapp-home/home-v2/home-v2.js:6487`、`packages/miniapp-home/home-v2/home-v2.js:6504`、`packages/miniapp-home/deps/tux-meter-sdk.js:168` |

---

## 1. 额度模型

### 1.1 单位

- 用户看到和 API 返回的数量都以「积分」计。文案证据：`deps/4.js:1827`「文档内可用总积分」、`:1844`「会员积分」、`:1889`「已用{{used}}/{{total}}积分」。
- 积分的用途是兑换 Token 额度。`deps/4.js:1824`：「原 2000 积分＝500 积分…可兑换的 Token 总量不变」。
- 单项积分池可带 `capacityUnit`。当单位等于 `credits` 时，前端把数量格式化为两位小数（`packages/miniapp-home/home-v2/home-v2.js:6994-7002`）。因此「credits」是底层单位，「积分」是展示单位。

### 1.2 积分池

`packages/miniapp-home/home-v2/home-v2.js:6980-6988` 定义单个池的解析函数 `c(key, pool)`，读取字段：

| 字段 | 语义 | 证据 |
|---|---|---|
| `remainingDisplay` | 池余额（字符串，已格式化） | `packages/miniapp-home/home-v2/home-v2.js:6984` |
| `cycleGrantDisplay` | 本周期发放量（字符串） | `packages/miniapp-home/home-v2/home-v2.js:6985` |
| `nextExpireTime` | 下次过期时间（Unix 秒） | `packages/miniapp-home/home-v2/home-v2.js:6986` |
| `nextExpireAmountDisplay` | 下次过期数量（字符串） | `packages/miniapp-home/home-v2/home-v2.js:6987` |

`packages/miniapp-home/home-v2/home-v2.js:7065` 组装文档积分行：

```
documentRows = [
  (会员积分) 仅当 documentVipLevel 不是 NONE(1)/NORMAL(2) 时加入 member 行，
  (扩容包积分) expansion,
  (任务积分) task
].filter(余额非零)
```

- 会员积分键名 `member`，界面名「会员积分」（`deps/4.js:1844`）。
- 扩容包键名 `expansion`，界面名「扩容包积分」（`deps/4.js:1837`）。
- 任务积分键名 `task`，界面名「任务积分」（`deps/4.js:1861`）。
- Buddy One 池来自 `buddyOneResourceSummary.creditGroups`（`packages/miniapp-home/home-v2/home-v2.js:7005-7021`、`:7066`）。每组读 `kind`、`name`、`cycleRemainCapacity`、`capacityUnit`。
- 其它文案里存在但小程序未解析的池：购买积分、平台奖励积分、套餐积分、其他积分（`deps/4.js:1851/1858/1859/1849`）。这些是网页端文案，小程序没有读取点 → 未决。

### 1.3 周期

- 会员积分按月：文案「{{date}} 重置至{{count}}积分」（`deps/4.js:1846`）；`packages/miniapp-home/home-v2/home-v2.js:7537-7540` 仅在 `key === "member"` 且 `expireTime > 0` 且等级数量 > 0 时显示。
- `packages/miniapp-home/home-v2/home-v2.js:8377-8379`：`count = PLUS ? 1200 : SUPER ? 500 : 0`。常量在 `packages/miniapp-home/deps/78.js:1978`（`w = 1200`，导出名 `g`）与 `:1977`（`k = 500`，导出名 `p`）。这是界面提示常量，不等于服务端实际发放值。
- 其它池：`packages/miniapp-home/home-v2/home-v2.js:7541-7544` 用 `refill`（即 `cycleGrantDisplay`）显示「每月自动补满至{{count}}」。说明扩容包/任务池也可能按周期补满。
- 过期：`nextExpireTime` + `nextExpireAmountDisplay`，文案「其中{{count}}积分将于{{date}}过期」（`deps/4.js:1838`）。

### 1.4 额度窗口总表

| 额度窗口 | 接口与字段 | 单位 | 周期 | 是否免费/赠送 | 哪些账号展示 | 证据 |
|---|---|---|---|---|---|---|
| 会员积分 | `POST /v2/vipcenter/aitoken/get-v2` 的 `result.documentIdentity`（remainingDisplay / cycleGrantDisplay / nextExpireTime / nextExpireAmountDisplay） | 积分 | 按月重置；提示文案「{{date}} 重置至{{count}}积分」 | 会员权益，非免费 | `vip_level` 为 SUPER 或 PLUS；NORMAL 与免费不展示 | `packages/miniapp-home/home-v2/home-v2.js:7065`、`:7537-7540`、`:8377-8379` |
| 扩容包积分 | 同一接口 `result.documentPurchased`（同上四字段） | 积分 | 按 `nextExpireTime` 过期；`cycleGrantDisplay` 非 0 时按月补满 | 需购买 | 购买过扩容包的账号 | `packages/miniapp-home/home-v2/home-v2.js:7065`、`:7541-7544` |
| 任务积分 | 同一接口 `result.documentTask`（同上四字段） | 积分 | 按 `nextExpireTime`；任务可重复获取（`max_count`） | 免费可获取 | 完成过 AI 任务的账号 | `packages/miniapp-home/home-v2/home-v2.js:7065`、`:7239-7257` |
| Buddy One 积分 | 同一接口 `result.buddyOneResourceSummary.creditGroups[]`（kind / name / cycleRemainCapacity / capacityUnit） | 积分；`capacityUnit=credits` 时两位小数 | 每个 group 有自己的周期余量；周期定义在 Buddy One 侧 | 取决于 Buddy One 账号权益 | 已绑定 Buddy One 的账号 | `packages/miniapp-home/home-v2/home-v2.js:7005-7021`、`:7066` |
| 合并余额 | 同一接口 `result.combinedRemaining` / `combinedRemainingDisplay` / `combinedTotalDisplay` / `combinedTotalAvailable` / `combinedBalanceAvailable` | 积分 | 汇总口径 | — | `combinedBalanceAvailable=true` 时有效 | `packages/miniapp-home/home-v2/home-v2.js:7023-7050` |
| 功能权益（非 AI） | `POST /v2/vipcenter/rights/get` 的 `result.info[0].rest/total` | 次 | 由权益定义，包内未展开 | 非会员可试用 1 次 | 拥有该权益的账号 | `packages/miniapp-home/deps/45.js:136-145`、`deps/4.js:2757` |
| 存储空间（非 AI） | `POST /v2/file/suite/space` 的 `result.total/used` | 字节 | 套餐有效期内 | 免费空间 1GB（文案） | 所有账号 | `packages/miniapp-home/home-v2/home-v2.js:3414-3420`、`deps/4.js:2319` |

说明：
- 「是否免费/赠送」来自文案与池的存在条件，不是服务端计费规则。服务端真实规则需抓包（未决 Q2/Q3）。
- 没有找到「每日免费 AI 次数」这一窗口。

---

## 2. 额度接口

### 2.1 总览 `POST /v2/vipcenter/aitoken/get-v2`

- 常量定义：`packages/miniapp-home/deps/78.js:1962`（模块 96 导出名 `z`）。
- 调用点：`packages/miniapp-home/home-v2/home-v2.js:137`，body `{}`，POST。
- 外层校验：`retcode` 必须为 0；缺 `result` 抛错（`packages/miniapp-home/home-v2/home-v2.js:63-80`）。
- 同时请求 `POST /api/v6/account-mgr/buddyone/status`，读 `result.bound`（`packages/miniapp-home/home-v2/home-v2.js:141-167`）。

响应字段（全部来自 `packages/miniapp-home/home-v2/home-v2.js:6944-7070` 的读取点）：

| 字段 | 类型 | 语义 | 读取点 |
|---|---|---|---|
| `documentRemainingDisplay` | string | 文档积分余额（格式化） | `:7035`、`:7055`、`:7043` |
| `documentTotalDisplay` | string | 文档积分总量（格式化） | `:7044` |
| `documentVipLevel` | number | 账号套餐等级，枚举见 §3.1 | `:7065` |
| `documentIdentity` | object | 会员积分池（remainingDisplay/cycleGrantDisplay/nextExpireTime/nextExpireAmountDisplay） | `:7065` → `:6980` |
| `documentPurchased` | object | 扩容包积分池，同上四字段 | `:7065` |
| `documentTask` | object | 任务积分池，同上四字段 | `:7065` |
| `combinedRemaining` | number | 合并余额（文档 + Buddy One） | `:7025` |
| `combinedRemainingDisplay` | string | 合并余额（格式化） | `:7062` |
| `combinedTotalDisplay` | string | 合并总量（格式化） | `:7040` |
| `combinedTotalAvailable` | boolean | 合并总量是否可用 | `:7040` |
| `combinedBalanceAvailable` | boolean | 合并余额是否可用 | `:7036`、`:7055` |
| `buddyOneStatusAvailable` | boolean | Buddy One 状态是否可用 | `:7047` |
| `buddyOneVipActive` | boolean | Buddy One VIP 是否有效 | `:7047` |
| `buddyOneBindingStatusAvailable` | boolean | 绑定状态是否可用 | `:7047` |
| `buddyOneBound` | boolean | 是否已绑定 Buddy One | `:7047` |
| `buddyOneBalanceAvailable` | boolean | Buddy One 余额是否可用 | `:7047`、`:7055` |
| `buddyOneRemainingDisplay` | string | Buddy One 余额（格式化） | `:7056` |
| `buddyOneVipExpireTime` | number | Buddy One VIP 到期（Unix 秒） | `:7058` |
| `buddyOneResourceSummary` | object | Buddy One 明细，含 `creditGroups` | `:7066` → `:7006` |
| `buddyOneResourceSummary.creditGroups[].kind` | string | 池标识 | `:7012` |
| `buddyOneResourceSummary.creditGroups[].name` | string | 池名称 | `:7013` |
| `buddyOneResourceSummary.creditGroups[].cycleRemainCapacity` | string/number | 本周期剩余量 | `:7015` |
| `buddyOneResourceSummary.creditGroups[].capacityUnit` | string | 单位，`credits` 时按两位小数展示 | `:7002`、`:7009` |
| `newlyCompletedTaskIds` | number[] | 本次新完成的任务 id | `packages/miniapp-home/home-v2/home-v2.js:7196-7206` 模块 `b`（`newlyCompletedTaskIds`） |
| `amountScale` | number | 流水数量缩放（旧积分换算） | `:7104` |

合并口径：当 `combinedBalanceAvailable` 为真且有 `combinedRemaining` 时，用 `combinedRemaining`；否则用 `documentRemainingDisplay`。总量同理取 `combinedTotalDisplay` 或 `documentTotalDisplay`（`packages/miniapp-home/home-v2/home-v2.js:7023-7050`）。

### 2.2 积分流水

调用点：`packages/miniapp-home/home-v2/home-v2.js:203-230`（函数 `A`）。

| 场景 | 接口 | 请求体 | 读取点 |
|---|---|---|---|
| 文档积分 | `POST /v2/vipcenter/aitoken/points/list` | `{page, page_size, aggregate_by_task:true}` | `packages/miniapp-home/home-v2/home-v2.js:212-220` |
| Buddy One 积分 | `POST /v2/vipcenter/aitoken/points/buddy-one/list` | `{page, page_size, start_time, end_time}`；时间区间由 `packages/miniapp-home/home-v2/home-v2.js:7128-7133` 按月生成 | 同上 |
| 历史（旧规则） | `POST /v2/vipcenter/aitoken/list` | `{page, pageSize}` | 同上 |

分页默认 `pageSize = 20`（`packages/miniapp-home/deps/78.js:1969`）。

响应解析：`packages/miniapp-home/home-v2/home-v2.js:7097-7123`。

| 字段 | 语义 |
|---|---|
| `records[].operationId` / `sessionId` | 记录 id |
| `records[].title` | 任务名/记录名 |
| `records[].createTime` / `consumeTime` | 时间（Unix 秒；文档流水按 `createTime`，旧流水按 `consumeTime`） |
| `records[].amountUnits` | 数量（按 `amountScale` 缩放） |
| `records[].count` / `countDisplay` | 旧流水的数量与展示值 |
| `records[].type` | 1 增加 / 2 消耗 |
| `records[].requestId` / `requestTime` / `inputTrunc` / `appType` / `creditDisplay` | 历史流水字段（`packages/miniapp-home/home-v2/home-v2.js:7110-7118`） |
| `total` / `page` / `pageSize` | 分页 |

### 2.3 确认新积分 `POST /v2/vipcenter/aitoken/ack`

- 调用点：`packages/miniapp-home/home-v2/home-v2.js:191`，body `{}`。
- 用途：把本次新到账积分标记为已展示（`packages/miniapp-home/home-v2/home-v2.js:188-195`）。无响应字段读取。

### 2.4 任务积分 `GET /api/v6/promotion/ai-task/list`

- 调用点：`packages/miniapp-home/home-v2/home-v2.js:242`。
- 响应解析：`packages/miniapp-home/home-v2/home-v2.js:7239-7257`。

| 字段 | 语义 |
|---|---|
| `task_groups` / `taskGroups` | 任务分组 |
| `group.type` / `group.title` | 分组类型、标题 |
| `group.tasks[].task_id` / `taskId` | 任务 id |
| `group.tasks[].name` / `description` | 任务名、描述 |
| `group.tasks[].points` | 完成一次得多少积分 |
| `group.tasks[].status` | 2 = 已完成 |
| `group.tasks[].completed_count` / `max_count` | 已做次数 / 上限次数 |
| `today_task_earned_points` / `todayTaskEarnedPoints` | 今日任务所得积分 |
| `newly_completed_task_ids` / `newlyCompletedTaskIds` | 新完成任务 |

任务 id 语义（`packages/miniapp-home/home-v2/home-v2.js:7275`）：2 = 首次问答、3 = 生成PPT、4 = 文档解析、5 = 登录成功。完成后的引导动作 `packages/miniapp-home/home-v2/home-v2.js:7277-7287`。

### 2.5 积分池偏好 `POST /v2/vipcenter/aitoken/points/preference/set`

- 只在调试场景构造器里出现：`deps/17.js:1929` 定义路径，`:2691-2713` 为该接口造 mock。
- 请求字段：`preferred_pool`（mock 用 `echo` 把请求字段回填到 `result.effectivePool`）。
- 响应字段：`result.effectivePool`、`result.explicitlySet`、`result.effectivePoolAvailable`、`result.buddyOneBound`、`result.buddyOneActive`、`result.buddyOneStatusAvailable`。
- 本包内没有业务调用点 → 这是网页端（PC）接口，小程序不调用（推断）。插件若要做「优先扣哪个池」，需按此接口补齐真机验证。

### 2.6 额度不足的错误码

- Agent 运行错误码表：`packages/miniapp-home/deps/74.js:18508-18524`。
  - 439902 未登录、439903 无权限、439904 取凭证失败、439905 参数错误、439906 请求过多、439907 积分不足。
- 439907 处理：`packages/miniapp-home/deps/74.js:18704-18716`，匹配 `retcode === "439907"` 后展示 `TOC_INSUFFICIENT_CREDITS` 卡片。
- 分段引导：`packages/miniapp-home/deps/74.js:18455-18495`。
  - `buddy-one`：小程序文案「可在腾讯文档积分页查看积分」，跳转 `/asset-center?tab=ai`。
  - `svip-plus`：「购买扩容包获得更多积分」。
  - `svip`：「升级会员获得更多积分」，购买参数 `part_aid = aichatplus_aipoints`。
  - 其它（含免费/vip）：「开通会员获得更多积分」，`part_aid = aichatsvip_aipoints`。
  - 购买页基址：`//docs.qq.com/vip`（可用 `AppConfig.normal.runtime.domainName` 覆盖，`packages/miniapp-home/deps/74.js:18463-18464`）。
  - 资产中心地址：`<base>/asset-center?tab=ai&aid=txdocs_default_default_aihomepage_aipoints_aichat`（`packages/miniapp-home/deps/74.js:18497-18499`）。

---

## 3. 套餐等级

### 3.1 `vip_level` 枚举

`deps/18.js:9291`（模块 54 导出 `d`）：

| 值 | 名称 | 语义 |
|---|---|---|
| 1 | NONE | 免费 |
| 2 | NORMAL | 文档会员 |
| 3 | SUPER | 文档超级会员 |
| 4 | PLUS | 文档超级会员Plus |
| 5 | Unavailable | 不可用/异常 |

同一枚举另有一份字符串版本用于资产卡展示：`packages/miniapp-home/home-v2/home-v2.js:3109`（`none/vip/super_vip/super_vip_plus/expired_in_15_days/expired_beyond_15_days`）。

`vip_level` 出现的接口：

| 接口 | 字段路径 | 语义 | 证据 |
|---|---|---|---|
| `GET /api/vipcenter/info/all` | `result.all.info.vip_level` | 当前账号套餐等级 | `deps/18.js:10903`、`packages/miniapp-home/home-v2/home-v2.js:101` |
| `POST /api/personalize/owner/viplevel` | `result.vip_level` | 文档所有者的套餐等级 | `deps/18.js:402` |
| `POST /v2/vipcenter/aitoken/get-v2` | `result.documentVipLevel` | 账号套餐等级（用于决定是否展示会员积分子行） | `packages/miniapp-home/home-v2/home-v2.js:7065` |
| `GET /cgi-bin/online_docs/user_info` | `vip.vip_level`（`vip` 为 JSON 字符串） | 账号套餐等级 | `packages/miniapp-home/deps/53.js:1228` |

`memberType` / `member_type`：未找到。全包检索无此字段，套餐类型统一用 `vip_level` + 三个订阅对象（`vip`/`super_vip`/`super_vip_plus`）表达。

### 3.2 `GET /api/vipcenter/info/all`

调用点：`deps/18.js:10901`、`packages/miniapp-home/deps/53.js:1266`、`packages/miniapp-home/home-v2/home-v2.js:93`、`packages/miniapp-home/home-v2/home-v2.js:3438`。

响应结构（`data.result.all`）：

| 字段 | 语义 | 读取点 |
|---|---|---|
| `info.vip_level` | 套餐等级，见 §3.1 | `deps/18.js:10903`；`packages/miniapp-home/deps/53.js:1269`；`packages/miniapp-home/home-v2/home-v2.js:101` |
| `info.expired_status` | 是否过期（1 = 已过期） | `packages/miniapp-home/home-v2/home-v2.js:3535`；`packages/miniapp-home/deps/74.js:21313` |
| `info.renewal_status` | 是否自动续费（>0 为是） | `packages/miniapp-home/home-v2/home-v2.js:3536` |
| `info.corp_vip_level` | 企业会员等级 | `packages/miniapp-home/deps/53.js:1273` |
| `info.avatar_pendant_url` / `avatar_frame_url` | 头像框 | `packages/miniapp-home/deps/53.js:1270` |
| `info.badge_url` | 铭牌 | `packages/miniapp-home/deps/53.js:1276` |
| `info.cursor` / `cursor_id` | 会员光标 | `packages/miniapp-home/deps/53.js:1274-1275` |
| `vip.status` / `vip.end_time` | 文档会员：2 = 生效 | `deps/18.js:10903` |
| `super_vip.status` / `end_time` | 超级会员 | 同上 |
| `super_vip_plus.status` / `end_time` | 超级会员Plus | 同上 |
| `buddy_one.status` / `end_time` | Buddy One 会员 | 同上；`packages/miniapp-home/home-v2/home-v2.js:3541` |

`status` 枚举：`deps/18.js:9340`（模块 54 导出 `e`）：1 ClOSE、2 OPEN、3 EXPIRED。代码用 `=== 2` 判断生效（`deps/18.js:10903`、`packages/miniapp-home/home-v2/home-v2.js:105-113`、`packages/miniapp-home/deps/74.js:21311`）。

等级判定优先级（`packages/miniapp-home/home-v2/home-v2.js:105-117`）：
`super_vip_plus.status === 2` → PLUS；否则 `super_vip.status === 2` → SUPER；否则 `vip.status === 2` → NORMAL；否则免费。

资产卡另有 15 天过期分档：`Math.abs(now - expire) < 1296e6` 毫秒内为 `EXPIRED_IN_15_DAYS`，否则 `EXPIRED_BEYOND_15_DAYS`（`packages/miniapp-home/home-v2/home-v2.js:3554-3555`）。

### 3.3 `POST /api/personalize/owner/viplevel`

- 用途：拿文档所有者的套餐等级，用于文档级会员能力判断。
- 请求：`{file_id}`（`deps/18.js:398`），或 `{file_id, get_all:true}`（`deps/18.js:5504`）。
- 响应：`data.retcode`、`data.result.vip_level`（`deps/18.js:402`）；另一处还读 `vip_info`（字符串或对象）里的 `badge_url`（`deps/18.js:8293-8304`）。
- 证据等级：反编译实证（调用点与字段读取）。

### 3.4 功能权益次数（与 AI 额度分开）

`/v2/vipcenter/rights/get` 与 `/v2/vipcenter/rights/consume` 管的是功能权益（PDF 转 Word/Excel/PPT、翻译、存储空间等），不是 AI 积分。

- 权益 id 枚举：`packages/miniapp-home/deps/45.js:55`：0 NONE、1 SPACE、2 PDF_TO_WORD、3 PDF_TO_EXCEL、4 PDF_TO_SLIDE、5 TRANSLATE。
- 查询：`POST /v2/vipcenter/rights/get` body `{id:[ids]}` → `data.cgicode`、`data.result.info[0].rest/total`（`packages/miniapp-home/deps/45.js:136-145`）。
- 消耗：`POST /v2/vipcenter/rights/consume` body `{id, count}`（`packages/miniapp-home/deps/45.js:118-126`）。
- 单项查询：`POST /v2/vipcenter/right/get` body `{id}` → `result.info.total/rest`（`packages/miniapp-home/home-v2/home-v2.js:3456-3462`）。资产卡用 `id=28` 查文库权益（`packages/miniapp-home/home-v2/home-v2.js:3522`）。
- 会员门槛示例：`deps/18.js:9345-9347` 用 `vipLevel → 允许的权益 id` 做判断：PLUS/SUPER 允许 [1,2,3,4]，NORMAL 允许 [2,3,4]，免费与 Unavailable 为空。
- 免费试用文案：「非会员可免费{{rightName}}1次。」（`deps/4.js:2757`）；用尽文案：「免费次数已用完，开通会员可享无限次。」（`deps/4.js:2805`）。

### 3.5 存储空间（套餐相关）

- `POST /v2/file/suite/space` body `{}` → `result.total`、`result.used`（`packages/miniapp-home/home-v2/home-v2.js:3414-3420`）。
- 资产卡只展示，不参与 AI 额度。

---

## 4. 是否免费、限制与付费引导

### 4.1 是否免费

结论：AI 助手不是「对所有用户无限免费」，也不是「必须会员」。它是积分制：

1. 免费用户没有会员积分池。`packages/miniapp-home/home-v2/home-v2.js:7065` 只在 `documentVipLevel` 不属于 {NONE, NORMAL} 时加入 member 行。NORMAL（文档会员）也没有 member 行。
2. 免费用户仍可有任务积分、扩容包积分、Buddy One 积分（`packages/miniapp-home/home-v2/home-v2.js:7065-7066`）。
3. 客户端不拦免费用户发起对话。`MpAuthService` 只返回登录态与套餐名（`packages/miniapp-home/deps/74.js:21325-21390`）。
4. 额度耗尽时服务端返回 439907，前端按套餐展示付费引导（§2.6）。

### 4.2 次数上限

未找到 AI 的每日次数上限。检索到的事实：

- 文案表 `deps/4.js` 检索 `次数` 只命中：超级会员封面 10 次（`deps/4.js:2546`）、解绑次数（`deps/4.js:3276`）、通用权益「免费次数已用完」（`deps/4.js:2805`）。没有 AI 助手次数文案。
- 没有「今日次数已用完」文案，也没有每日 AI 计数常量。
- AI 的限制是积分余额 + 服务端 439907。

### 4.3 付费引导入口

| 入口 | 地址/参数 | 证据 |
|---|---|---|
| 积分资产中心（小程序） | `https://docs.qq.com/vip/h5-asset-center?tab=ai&aid=<part_aid>` | `packages/miniapp-home/deps/78.js:1973`、`packages/miniapp-home/home-v2/home-v2.js:254-258` |
| 资产卡 AI 行 | `https://docs.qq.com/vip/h5-asset-center?tab=ai&fromPage=persnlpanel` | `packages/miniapp-home/home-v2/home-v2.js:3506` |
| 开会员/升级 | `part_aid = aichatsvip_aipoints`（免费/vip）、`aichatplus_aipoints`（svip） | `packages/miniapp-home/deps/74.js:18487` |
| 会员购买页 | `https://docs.qq.com/vip`（桌面）或 `/vip/h5-pay?aid=...` | `packages/miniapp-account/vip-pay/vip-pay.js:36-38` |
| 扩容包购买 | `https://docs.qq.com/vip/capacity-pay?aid=...` | `packages/miniapp-account/capacity-pay/capacity-pay.js:35-37` |

文案（简体，`deps/4.js`）：
- 「会员积分」「每月自动补满至{{count}}」「{{date}} 重置至{{count}}积分」（`:1844-1846`）。
- 「做任务领积分」「升级得积分」「续费享积分」（`:1860`、`:1864`、`:1857`）。
- 「绑定BuddyOne账号，腾讯AI产品积分互通」（`:1829`）。
- 「积分已消耗完毕，开通会员获得更多积分。」（`packages/miniapp-home/deps/74.js:3921`）。
- 英文 `workspace.credits.insufficient_mp`: "Subscribe for more credits"（`packages/miniapp-home/deps/74.js:3721`）。

### 4.4 会员权益 vs AI 额度

| 维度 | 会员权益（rights） | AI 额度（aitoken/points） |
|---|---|---|
| 接口 | `/v2/vipcenter/rights/get`、`/rights/consume`、`/right/get` | `/v2/vipcenter/aitoken/*` |
| 单位 | 次（rest/total） | 积分（可两位小数） |
| 周期 | 由权益定义（未在包内展开） | 会员池按月；其它池带 `nextExpireTime` |
| 免费用户 | 可试用 1 次（`deps/4.js:2757`） | 无会员池；有任务/购买/Buddy One 池 |
| 会员门槛 | 有（`deps/18.js:9345-9347`） | 无客户端门槛，服务端按积分扣减 |
| 证据 | 反编译实证 | 反编译实证 |

---

## 5. 计量与触达 SDK 的更正

原线索：「`packages/miniapp-home/deps/tux-meter-sdk.js` 是混元（腾讯 TUX）计量 SDK，appId/appKey 设为 tdoc、domain tux.qq.com」。

更正：TUX Meter 是问卷/触达 SDK，与 AI 计量无关。

- 初始化：`packages/miniapp-home/home-v2/home-v2.js:6487` 设置 `setAppId("tdoc")`、`setAppKey("tdoc")`、`setTuxDomain("https://tux.qq.com")`。
- 失败日志：`packages/miniapp-home/home-v2/home-v2.js:6499`「[TuxMeter] SDK init failed」、`packages/miniapp-home/home-v2/home-v2.js:6504`「[TuxMeter] Survey parse failed」。
- SDK 请求路径：`/surveys/<business>/inapp`（`packages/miniapp-home/deps/tux-meter-sdk.js:168`）、`/surveys/<id>/upload`（`packages/miniapp-home/deps/tux-meter-sdk.js:189`）。
- 统计：`packages/miniapp-home/deps/tux-meter-sdk.js` 内 `survey` 出现 62 次、「问卷」11 次。

结论：`tux.qq.com` 只承载问卷拉取与上报。AI 额度不经过 TUX。客户端没有 AI 消耗计量代码，只有余额读取与错误码处理，因此计量在服务端（推断；依据是客户端无扣减调用，且 439907 由服务端返回）。

---

## 6. 相邻的「广告换权益」接口

这些接口与额度同属「免费获取权益」，但不是 AI 积分。列在这里避免混淆。

| 接口 | 方法 | 用途 | 证据 |
|---|---|---|---|
| `/api/promotion/advertise/right/token` | POST `{id}` | 取权益 token | `packages/miniapp-home/deps/116.js:105-107` |
| `/api/promotion/advertise/right/unlock` | POST `{token}` | 解锁权益 | `packages/miniapp-home/deps/116.js:120-122` |
| `/api/promotion/advertise/lottery` | POST `{ad_pos, token, activity_name, is_finish}` | 广告抽奖 | `packages/miniapp-home/deps/116.js:71-76` |
| `/api/promotion/voucher/token` | POST | 取券 token | `packages/miniapp-home/deps/116.js:134` |
| `/api/promotion/voucher/verify` | POST `{file_id, token}` | 校验券 | `packages/miniapp-home/deps/116.js:89-92` |
| `/api/wenku/checkfilepayment` | POST `{doc_id}` | 文库付费检查 | `packages/miniapp-home/deps/116.js:147-149` |

相关文案：「看广告免费领」「看广告免费领会员」（`deps/4.js:2544-2545`）。

---

## 7. AI 助手归属

- 小程序内 AI 助手由 WorkBuddy 提供：「Powered by WorkBuddy」（`packages/miniapp-home/deps/74.js:3935`）、「腾讯文档 X WorkBuddy」（`packages/miniapp-home/deps/74.js:3940`）。
- 对话入口：`POST /api/v6/agentgateway/chat`、`POST /api/v6/agentgateway/readstream`（`packages/miniapp-home/deps/74.js:15595`）。
- 会话管理：`/api/v6/agentgateway/runtimes`、`/runtime/delete|rename|pin`、`/cancel`、`/history`（`packages/miniapp-home/deps/74.js:15132-15140`）。
- Buddy One 是积分互通账号体系（`deps/4.js:1829`、`packages/miniapp-home/deps/74.js:3948`）。

---

## 8. 检索范围与「未找到」声明

已检索：

- 全包 `.js` 中的路径字面量：`aitoken`、`points`、`credit`、`quota`、`vipcenter`、`rights`、`vip`、`member`。
- 文案表 `deps/4.js`（中文/英文/繁体三份）中的：次数、免费、今日、每日、积分、额度、Token、会员、扩容包。
- 小程序 AI 面板实现：`packages/miniapp-home/home-v2/home-v2.js`（模块 151/308/365/395/535）。
- AI 对话 SDK：`packages/miniapp-home/deps/74.js`（chatbox、AgentErrorHandler、MpAuthService）。
- 计量 SDK：`packages/miniapp-home/deps/tux-meter-sdk.js`。
- 会员/支付页：`packages/miniapp-account/*`。

未找到：

1. AI 的每日次数上限或「今日次数已用完」文案。
2. AI 积分的「赠送」规则明细（新用户赠多少、每日登录赠多少）。只有任务积分入口与每日登录提示（`packages/miniapp-home/home-v2/home-v2.js:6903-6932` 的 `pendingDailyLogin` 逻辑），没有数量常量。
3. `aitoken/get-v2` 的服务端完整字段。上表只列客户端读取点，未被读取的字段无法确认。
4. `points/preference/set` 的真实请求/响应形态。仅有 mock 构造（`deps/17.js:2691-2713`），无业务调用点。
5. 免费用户是否默认获得一次性体验积分。包内未见常量。

---

## 9. 未决项

| 编号 | 未决问题 | 需要的证据 |
|---|---|---|
| Q1 | `get-v2` 全量响应键与真实数值 | PC 网页端抓包或真机抓包 |
| Q2 | 会员每月积分真实发放值（界面常量 500/1200 是否等于服务端） | 抓包对比 `documentIdentity.cycleGrantDisplay` |
| Q3 | 免费用户初始积分/每日登录积分数量 | 抓包 `ai-task/list` 与 `get-v2` |
| Q4 | `points/preference/set` 的池编号含义（`preferred_pool` 取值表） | PC 网页端调用 + 抓包 |
| Q5 | AI 是否对免费用户有隐藏的每日软限制 | 服务端错误码与抓包 |
| Q6 | `documentVipLevel` 与 `info.vip_level` 是否总是一致 | 抓包对比 |
