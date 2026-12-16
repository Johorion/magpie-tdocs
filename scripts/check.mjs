import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const ROOT = resolve(process.argv[2] ?? ".")
const failures = []
const checks = []

function expect(condition, label, reason) {
  checks.push({ label, ok: Boolean(condition) })
  if (!condition) failures.push(`${label} ｜ ${reason}`)
}

const pkgPath = join(ROOT, "package.json")
expect(existsSync(pkgPath), "package.json 存在", "插件必须是 npm 包")
const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {}
const magpie = pkg.magpie ?? {}
const providers = magpie.providers ?? {}
const providerIds = Object.keys(providers)

expect(pkg.name === "magpie-tdocs", "package.json name 是 magpie-tdocs", "插件包名要与仓库一致")
expect(/^\d+\.\d+\.\d+/.test(pkg.version ?? ""), "version 是语义化版本", "否则更新检测失效")
expect(pkg.type === "module", "type 是 module", "magpie 用 import() 加载")
expect(String(pkg.main ?? "") === "./index.mjs", "main 指向 index.mjs", "入口必须存在")
expect(String(pkg.exports ?? "") === "./index.mjs", "exports 指向 index.mjs", "入口必须存在")
expect(pkg.license === "MIT", "license 是 MIT", "清单要写许可")
expect(String(pkg.engines?.node ?? "").startsWith(">="), "engines.node 存在", "插件依赖 Node 22 的 fetch 与 WebSocket")
expect(String(pkg.description ?? "").length >= 20, "description 非空", "npm 元数据")
expect(Array.isArray(pkg.files) && pkg.files.includes("index.mjs") && pkg.files.includes("src"), "files 含 index.mjs 与 src", "发布漏文件")
expect(Array.isArray(pkg.keywords) && pkg.keywords.length >= 3, "keywords 至少 3 个", "检索")
expect(Boolean(magpie.name), "magpie.name 存在", "已安装列表要显示")
expect(String(magpie.icon ?? "").startsWith("data:image/png;base64,"), "magpie.icon 是 png data URI", "其它形式会被丢弃")
expect(magpie.maxConcurrency === undefined, "未写 magpie.maxConcurrency", "上游无并发依据")
expect(magpie.maxAccounts === undefined, "未写 magpie.maxAccounts", "上游无多账号并发依据")

function iconBytesOf(icon) {
  const marker = "base64,"
  const index = String(icon ?? "").indexOf(marker)
  if (index < 0) return 0
  return Buffer.from(String(icon).slice(index + marker.length), "base64").length
}

expect(iconBytesOf(magpie.icon) > 0 && iconBytesOf(magpie.icon) <= 1024 * 1024, "magpie.icon 解码后 ≤1MB", "超限会被丢弃")

expect(providerIds.length === 1 && providerIds[0] === "tdocs", "magpie.providers 只有 tdocs", "渠道元数据唯一来源")
const provider = providers.tdocs ?? {}
expect(provider.id === "tdocs", "providers.tdocs.id 与键一致", "id 要同时用于账号库与路由")
expect(provider.name === magpie.name, "providers.tdocs.name 与 magpie.name 一致", "显示名与官方一致")
expect(String(provider.website ?? "").startsWith("https://"), "providers.tdocs.website 是 https", "右上角官网链接")
expect(String(provider.api ?? "").startsWith("https://"), "providers.tdocs.api 是 https", "请求基址")
expect(String(provider.userAgent ?? "").length > 0, "providers.tdocs.userAgent 存在", "origin/referer/user-agent 从清单取")
expect(String(provider.icon ?? "").startsWith("data:image/png;base64,"), "providers.tdocs.icon 是 png data URI", "卡片图标")
expect(provider.icon === magpie.icon, "两处 icon 一致", "同一份官方 logo")
expect(iconBytesOf(provider.icon) <= 1024 * 1024, "providers.tdocs.icon 解码后 ≤1MB", "超限会被丢弃")
expect(provider.subscription?.hasSubscription === true, "subscription.hasSubscription 是 true", "渠道有订阅")
expect(Array.isArray(provider.subscription?.plans) && provider.subscription.plans.length >= 4, "subscription.plans 至少 4 档", "套餐清单")
expect(String(provider.subscription?.billing ?? "") === "积分", "subscription.billing 是积分", "计费单位")
expect(String(provider.subscription?.source ?? "").length > 0, "subscription.source 存在", "字段来源")
expect(String(provider.systemPrompt?.source ?? "").length > 0, "systemPrompt.source 存在", "未核实也要写明")

const entryPath = join(ROOT, String(pkg.main ?? "index.mjs"))
expect(existsSync(entryPath), "入口文件存在", "加载不到插件")
let loaded = null
if (existsSync(entryPath)) {
  try {
    loaded = await import(pathToFileURL(entryPath).href)
    expect(typeof loaded.default === "function", "默认导出是插件函数", "宿主加载插件函数")
    expect(/Plugin$/.test(loaded.default?.name ?? ""), "插件函数名以 Plugin 结尾", "便于宿主识别")
    expect(loaded._internal !== undefined, "导出 _internal 供测试", "测试要能校验内部")
  } catch (error) {
    expect(false, "入口能被 import", String(error?.message ?? error))
  }
}

if (loaded) {
  try {
    const hooks = await loaded.default({ magpie: { cardActions: true } })
    expect(typeof hooks.config === "function", "config 钩子存在", "官网链接要写进宿主配置")
    expect(hooks.auth !== undefined, "auth 存在", "登录与请求入口")
    expect(hooks.provider !== undefined, "provider 存在", "模型目录入口")
    expect(typeof hooks["chat.headers"] === "function", "chat.headers 钩子存在", "会话复用依赖 session 头")
    const config = {}
    await hooks.config(config)
    expect(config.provider?.tdocs?.name === provider.name, "config 写入 name", "清单与代码一致")
    expect(config.provider?.tdocs?.website === provider.website, "config 写入官网", `应为 ${provider.website}`)
    expect(hooks.auth.provider === provider.id, "auth.provider 与清单一致", "账号库按 provider 存")
    const labels = (hooks.auth.methods ?? []).map((method) => method.label)
    expect(labels.length > 0 && labels[0] === "浏览器登录", "浏览器登录是唯一且首个登录方式", "宿主按顺序展示")
    expect(labels.every((label) => !/chrome|edge|brave|chromium|夸克/i.test(label)), "登录 label 不含浏览器名", "label 要中性")
    expect(typeof hooks.auth.import === "function", "实现 auth.import", "多账号导入要返回数组")
    expect(typeof hooks.auth.loader === "function", "实现 auth.loader", "请求入口")
    expect(typeof hooks.auth.usage === "function", "实现 auth.usage", "额度卡片")
    expect(typeof hooks.auth.action === "function", "实现 auth.action", "导出账号依赖卡片动作")
    const models = await hooks.provider.models()
    expect(models && typeof models === "object" && !Array.isArray(models), "provider.models 返回对象", "宿主按 id 取模型")
    const entry = models?.["hy4-flash-free"]
    const pinned = models?.["deepseek-v4.1-flash"]
    const pro = models?.["deepseek-v4-pro"]
    expect(Boolean(entry) && entry.id === "hy4-flash-free", "默认模型键是上游实际 id", "hy4-flash-free")
    expect(Boolean(pinned) && pinned.id === "deepseek-v4.1-flash", "固定模型键是上游实际 id", "deepseek-v4.1-flash")
    expect(Boolean(pro) && pro.id === "deepseek-v4-pro", "pro 模型键是上游实际 id", "deepseek-v4-pro")
    expect(entry?.name === "Hy4 flash Free", "默认模型显示名取官方 UI 名称", "Hy4 flash Free")
    expect(entry?.free === true, "默认模型标记 free", "实测 0 积分且官方 UI 标免费")
    expect(pinned?.name === "DeepSeek V4.1 Flash", "固定模型显示名取官方 UI 名称", "DeepSeek V4.1 Flash")
    expect(pinned && !("free" in pinned), "固定模型不标 free", "实测有积分扣费")
    expect(pro?.name === "DeepSeek V4 Pro", "pro 模型显示名取官方 UI 名称", "DeepSeek V4 Pro")
    expect(pro && !("free" in pro), "pro 模型不标 free", "实测有积分扣费")
    expect(entry?.limit?.context === 1000000 && entry?.limit?.output === 40000, "默认模型 limit 是实测上下文与输出上限", "1000000 / 40000")
    expect(pinned?.limit?.context === 1000000 && pinned?.limit?.output === 40000, "固定模型 limit 与默认模型一致", "1000000 / 40000")
    expect(pro?.limit?.context === 1000000 && pro?.limit?.output === 40000, "pro 模型 limit 取 USAGE_UPDATE.size 与保守输出", "1000000 / 40000")
    expect(entry?.capabilities?.input?.text === true && entry?.capabilities?.input?.image === true, "默认模型声明文本与图片输入", "64×64 红图实测识别为红色")
    expect(entry?.capabilities?.reasoning === true, "默认模型声明推理能力", "实测返回 REASONING_MESSAGE_*")
    expect(entry?.capabilities?.toolcall === true, "默认模型声明工具调用", "请求解析器话术实测 tool_calls")
    expect(pinned?.capabilities?.input?.image === true && pinned?.capabilities?.reasoning === true && pinned?.capabilities?.toolcall === true, "固定模型声明图片、推理与工具", "2026-12-16 实测")
    expect(pro?.capabilities?.input?.image === true && pro?.capabilities?.reasoning === true && pro?.capabilities?.toolcall === true, "pro 模型声明图片、推理与工具", "2026-12-16 实测")
    expect(typeof hooks["chat.headers"] === "function", "chat.headers 可调用", "会话头注入")
    const headerOutput = {}
    await hooks["chat.headers"]({ sessionID: "conv-check" }, headerOutput)
    expect(headerOutput.headers?.[`x-${provider.id}-session`] === "conv-check", "chat.headers 写入会话头", "会话复用")
  } catch (error) {
    expect(false, "插件钩子能在空参数上加载", String(error?.message ?? error))
  }
}

const sourceFiles = []
for (const name of readdirSync(ROOT).filter((item) => /^index\.mjs$/.test(item))) sourceFiles.push(join(ROOT, name))
const srcDir = join(ROOT, "src")
if (existsSync(srcDir)) {
  for (const name of readdirSync(srcDir).filter((item) => item.endsWith(".mjs"))) sourceFiles.push(join(srcDir, name))
}

const sourceTexts = sourceFiles.map((file) => ({ file, short: file.split(/[\\/]/).slice(-1)[0], text: readFileSync(file, "utf8") }))
const combinedSource = sourceTexts.map((source) => source.text).join("\n")
const providerHost = new URL(provider.website).hostname

for (const source of sourceTexts) {
  const lines = source.text.split(/\r?\n/)
  const commentLines = lines.filter((line) => /(^|[^:])\/\//.test(line) || /\/\*/.test(line))
  expect(commentLines.length === 0, `${source.short} 无注释`, commentLines[0] ?? "")
  expect(!source.text.includes(provider.name), `${source.short} 不写死渠道名`, "渠道名只能来自清单")
  expect(!source.text.includes(provider.website), `${source.short} 不写死官网`, "官网只能在清单")
  expect(!source.text.includes(providerHost), `${source.short} 不写死官网域名`, "域名只能来自清单")
  expect(!/maxConcurrency|maxAccounts/.test(source.text), `${source.short} 不写并发上限`, "上游无依据")
  expect(!/风控|保号|封号|账号异常|被限制/.test(source.text), `${source.short} 无无证据的错误措辞`, "错误文案要有来源")
  expect(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(source.text), `${source.short} 无硬编码 JWT`, "看起来像真的 token")
  expect(!/["'][A-Za-z0-9+/=_-]{120,}["']/.test(source.text), `${source.short} 无超长内联凭据`, "疑似硬编码 token")
  expect(!/C:\\\\Users\\\\[A-Za-z0-9._-]+\\\\/.test(source.text), `${source.short} 无硬编码本机用户路径`, "换机器会失败")
}

expect(combinedSource.includes("本地策略"), "本地行为文案带本地策略标注", "用户可见错误要有来源")

const runtimePath = join(ROOT, "src", "browser-runtime.mjs")
if (existsSync(runtimePath)) {
  const digest = createHash("sha256").update(readFileSync(runtimePath)).digest("hex")
  expect(digest === "87d7d1eb8f1e709125b52abfdc8b478e33b024b1653a2203ead32ddcf4f93305", "browser-runtime.mjs 与基准字节一致", digest)
} else {
  expect(false, "browser-runtime.mjs 存在", "登录依赖受控浏览器运行时")
}

try {
  const { PATHS } = await import(pathToFileURL(join(ROOT, "src", "config.mjs")).href)
  const expected = ["AITOKEN", "AITOKEN_ACK", "AI_TASK_LIST", "CANCEL", "CHAT", "IMAGE_UPLOAD", "USER_INFO", "VIPCENTER_INFO"]
  expect(JSON.stringify(Object.keys(PATHS).sort()) === JSON.stringify(expected), "config.PATHS 覆盖 8 个实际使用的端点", Object.keys(PATHS).join(","))
  expect(Object.values(PATHS).every((url) => /^https:\/\//.test(url)), "config.PATHS 全部是 https", "请求基址")
} catch (error) {
  expect(false, "config.PATHS 可读取", String(error?.message ?? error))
}

function lineCountOf(text) {
  const lines = text.split(/\r?\n/)
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length
}

const readmePath = join(ROOT, "README.md")
expect(existsSync(readmePath), "README.md 存在", "交付要写使用说明")
if (existsSync(readmePath)) {
  const text = readFileSync(readmePath, "utf8")
  expect(text.includes(`${provider.website}/desktop`), "README 写明唯一登录入口", `${provider.website}/desktop`)
  expect(text.includes("已知限制"), "README 有已知限制", "未实测项要写清")
  expect(text.includes("docs/reverse/tdocs/"), "README 引用逆向产物", "实现依据要能追溯")
  expect(lineCountOf(text) <= 80, "README ≤ 80 行", "保持精简")
}

const changelogPath = join(ROOT, "CHANGELOG.md")
expect(existsSync(changelogPath), "CHANGELOG.md 存在", "版本记录")
if (existsSync(changelogPath)) {
  const text = readFileSync(changelogPath, "utf8")
  expect(text.includes("0.1.0") && text.includes("2026-12-13"), "CHANGELOG 记录 0.1.0 与日期", "初始版本")
}

expect(existsSync(join(ROOT, "docs", "reverse", "tdocs", "reconcile.md")), "docs/reverse/tdocs/reconcile.md 存在", "结论与代码对账")
expect(existsSync(join(ROOT, "docs", "parity.md")), "docs/parity.md 存在", "11 维对齐结论")
const parityPath = join(ROOT, "docs", "parity.md")
if (existsSync(parityPath)) {
  const text = readFileSync(parityPath, "utf8")
  expect(text.includes("已对齐 / 不适用 / 宿主限制 / 未对齐"), "parity 结论使用四值", "已对齐 / 不适用 / 宿主限制 / 未对齐")
  expect(lineCountOf(text) <= 45, "parity ≤ 45 行", "保持精简")
}

const testsDir = join(ROOT, "tests")
const testFiles = existsSync(testsDir) ? readdirSync(testsDir).filter((item) => item.endsWith(".test.mjs")) : []
expect(testFiles.length >= 5, "tests 至少 5 个测试文件", testFiles.join(","))
const propertyText = existsSync(join(testsDir, "property.test.mjs")) ? readFileSync(join(testsDir, "property.test.mjs"), "utf8") : ""
expect(propertyText.includes("ITERATIONS = 600"), "属性测试每项随机 600 例", "不变量要覆盖 500 例以上")

for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.label}`)
console.log(`\n通过 ${checks.filter((check) => check.ok).length} · 失败 ${failures.length}`)
if (failures.length > 0) {
  console.log("\n失败明细：")
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exit(1)
}
