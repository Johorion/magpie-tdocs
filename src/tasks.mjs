import { createSseParser } from "./chat.mjs"
import { PATHS } from "./config.mjs"
import { UpstreamError, apiGet, apiPost, businessErrorOf, checkJsonResponse } from "./http.mjs"
import { NAME } from "./manifest.mjs"

export const RUN_TASKS_ACTION_ID = "run-tasks"

export const RUN_TASKS_ACTION = Object.freeze({
  id: RUN_TASKS_ACTION_ID,
  label: "立即做任务",
  confirm: "会调用 AI 创建真实的文档或 PPT 文件，确认执行？",
})

const TASK_AI_CHAT = 2
const TASK_PPT = 3
const TASK_DOCUMENT = 4
const AI_CHAT_PROMPT = "你好"
const PPT_PROMPT = "帮我生成一份 5 页的 PPT，主题是季度项目复盘"
const DOCUMENT_CREATE_PROMPT = "帮我创建一篇简短的在线文档，标题为「任务测试文档」，正文一句话即可。"
const DOCUMENT_SUMMARY_PROMPT = "请总结这份文档的主要内容。"
const DEFAULT_TASK_TIMEOUT_MS = 120000
export const PPT_TASK_TIMEOUT_MS = 300000
const HTTP_SNIPPET_LIMIT = 300

function numberOrZero(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function normalizeTask(task) {
  return {
    taskId: Number(task?.task_id),
    name: String(task?.name ?? ""),
    description: String(task?.description ?? ""),
    points: numberOrZero(task?.points),
    status: Number(task?.status),
    completedCount: numberOrZero(task?.completed_count),
    maxCount: numberOrZero(task?.max_count),
  }
}

export function isTaskCompleted(task) {
  return Number(task?.status) === 2
}

export async function listTasks(credential, { fetchImpl = fetch, signal } = {}) {
  const response = await apiGet(PATHS.AI_TASK_LIST, credential, { fetchImpl, signal })
  const payload = await checkJsonResponse(response)
  const result = payload?.result ?? {}
  const groups = (Array.isArray(result.task_groups) ? result.task_groups : []).map((group) => ({
    type: String(group?.type ?? ""),
    title: String(group?.title ?? ""),
    tasks: (Array.isArray(group?.tasks) ? group.tasks : []).map(normalizeTask),
  }))
  return {
    groups,
    dailyEarned: numberOrZero(result.daily_earned_points),
    dailyLimit: numberOrZero(result.daily_points_limit),
    todayEarned: numberOrZero(result.today_task_earned_points),
    newlyCompleted: (Array.isArray(result.newly_completed_task_ids) ? result.newly_completed_task_ids : []).map(Number),
  }
}

function artifactOf(item) {
  const fileId = String(item?.file_id ?? "").trim()
  if (!fileId) return null
  return {
    fileId,
    title: String(item?.title ?? ""),
    url: String(item?.url ?? ""),
    mimeType: String(item?.mime_type ?? ""),
  }
}

function runErrorOf(payload) {
  const retcode = Number(payload?.retcode)
  const message = String(payload?.message ?? "").trim()
  if (Number.isInteger(retcode)) {
    const business = businessErrorOf({ retcode, msg: message })
    if (business) return business
  }
  return { status: 502, message: message || "服务暂时不可用,请稍后重试", signIn: "" }
}

function createTurnSignal(timeoutMs, hostSignal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  const signals = hostSignal ? [hostSignal, controller.signal] : [controller.signal]
  return {
    signal: AbortSignal.any(signals),
    cleanup() {
      clearTimeout(timer)
    },
  }
}

async function readJsonError(response) {
  const text = await response.text().catch(() => "")
  let payload = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = null
  }
  const business = response.ok ? businessErrorOf(payload) : null
  if (business) throw new UpstreamError(business.message, business)
  const snippet = text.trim().slice(0, HTTP_SNIPPET_LIMIT)
  throw new UpstreamError(snippet || `${NAME} 返回 HTTP ${response.status}`, { status: response.ok ? 502 : response.status })
}

async function readChatTurn({ credential, contentParts, timeoutMs, stopOnArtifacts, fetchImpl, signal }) {
  const turn = createTurnSignal(timeoutMs, signal)
  const readerHolder = { reader: null }
  try {
    const response = await apiPost(PATHS.CHAT, {
      thread_id: "",
      messages: [{ role: "user", content_parts: contentParts }],
      contexts: [{ channel: "home", params: JSON.stringify({ channel: "home", fileId: "" }) }],
    }, credential, { fetchImpl, signal: turn.signal, accept: "text/event-stream" })
    if (!response.ok) return await readJsonError(response)
    const contentType = response.headers.get("content-type") ?? ""
    if (/json/i.test(contentType)) return await readJsonError(response)
    const body = response.body
    if (!body) throw new UpstreamError("上游返回空事件流（本地策略）", { status: 502 })
    const reader = body.getReader()
    readerHolder.reader = reader
    const decoder = new TextDecoder()
    const parser = createSseParser()
    const artifacts = []
    let text = ""
    let finished = false
    let stopRequested = false
    const handleFrame = (frame) => {
      const raw = String(frame.data ?? "").trim()
      if (!raw) return
      let payload = null
      try {
        payload = JSON.parse(raw)
      } catch {
        return
      }
      if (!payload || typeof payload.type !== "string") return
      if (payload.type === "TEXT_MESSAGE_CONTENT" || payload.type === "TEXT_MESSAGE_CHUNK") {
        if (typeof payload.delta === "string") text += payload.delta
        return
      }
      if (payload.type === "CUSTOM" && String(payload.name ?? "") === "ARTIFACTS") {
        for (const item of Array.isArray(payload?.value?.artifacts) ? payload.value.artifacts : []) {
          const artifact = artifactOf(item)
          if (artifact) artifacts.push(artifact)
        }
        if (stopOnArtifacts && artifacts.length > 0) stopRequested = true
        return
      }
      if (payload.type === "RUN_FINISHED") {
        finished = true
        return
      }
      if (payload.type === "RUN_ERROR") {
        const error = runErrorOf(payload)
        throw new UpstreamError(error.message, error)
      }
    }
    while (!finished && !stopRequested) {
      const chunk = await reader.read()
      if (chunk.done) {
        for (const frame of parser.end()) handleFrame(frame)
        break
      }
      for (const frame of parser.push(decoder.decode(chunk.value, { stream: true }))) handleFrame(frame)
    }
    return { text, artifacts }
  } catch (error) {
    if (error?.name === "AbortError") throw new UpstreamError("任务执行超时（本地策略）", { status: 504 })
    throw error
  } finally {
    turn.cleanup()
    if (readerHolder.reader) {
      try {
        await readerHolder.reader.cancel()
      } catch {}
    }
  }
}

function completedOutcome(task) {
  return { status: "completed", taskId: task.taskId, name: task.name, points: task.points }
}

function failedOutcome(task, reason) {
  return { status: "failed", taskId: task.taskId, name: task.name, reason: String(reason?.message ?? reason) }
}

export async function completeTask(task, credential, { fetchImpl = fetch, signal } = {}) {
  try {
    if (task.taskId === TASK_AI_CHAT) {
      await readChatTurn({
        credential,
        contentParts: [{ type: "text", text: AI_CHAT_PROMPT }],
        timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
        stopOnArtifacts: false,
        fetchImpl,
        signal,
      })
      return completedOutcome(task)
    }
    if (task.taskId === TASK_PPT) {
      const turn = await readChatTurn({
        credential,
        contentParts: [{ type: "text", text: PPT_PROMPT }],
        timeoutMs: PPT_TASK_TIMEOUT_MS,
        stopOnArtifacts: true,
        fetchImpl,
        signal,
      })
      if (!turn.text && turn.artifacts.length === 0) return failedOutcome(task, "上游没有返回文本或 PPT 产物")
      return completedOutcome(task)
    }
    if (task.taskId === TASK_DOCUMENT) {
      const created = await readChatTurn({
        credential,
        contentParts: [{ type: "text", text: DOCUMENT_CREATE_PROMPT }],
        timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
        stopOnArtifacts: true,
        fetchImpl,
        signal,
      })
      const artifact = created.artifacts[0]
      if (!artifact) return failedOutcome(task, "没有拿到文档 file_id")
      await readChatTurn({
        credential,
        contentParts: [
          {
            type: "online_doc",
            online_doc: {
              file_id: artifact.fileId,
              title: artifact.title || "任务测试文档",
              mime_type: artifact.mimeType || "application/vnd.tdocs-apps.doc",
              url: artifact.url,
            },
          },
          { type: "text", text: DOCUMENT_SUMMARY_PROMPT },
        ],
        timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
        stopOnArtifacts: false,
        fetchImpl,
        signal,
      })
      return completedOutcome(task)
    }
    return { status: "skipped", taskId: task.taskId, name: task.name, reason: `未知任务 ${task.taskId}` }
  } catch (error) {
    return failedOutcome(task, error)
  }
}

export async function runTasks(credential, { fetchImpl = fetch, signal } = {}) {
  const before = await listTasks(credential, { fetchImpl, signal })
  const tasks = before.groups.flatMap((group) => group.tasks)
  const pending = tasks.filter((task) => !isTaskCompleted(task))
  const completed = []
  const failed = []
  const skipped = []
  for (const task of pending) {
    const outcome = await completeTask(task, credential, { fetchImpl, signal })
    if (outcome.status === "completed") completed.push(outcome)
    else if (outcome.status === "failed") failed.push(outcome)
    else skipped.push(outcome)
  }
  const after = await listTasks(credential, { fetchImpl, signal })
  const earned = Math.max(0, after.todayEarned - before.todayEarned)
  await checkJsonResponse(await apiPost(PATHS.AITOKEN_ACK, {}, credential, { fetchImpl, signal }))
  return {
    completed,
    failed,
    skipped,
    earned,
    todayEarned: after.todayEarned,
    dailyLimit: after.dailyLimit,
    hadPending: pending.length > 0,
    tasks: after,
  }
}

export function taskResultMessage(result) {
  const todayEarned = numberOrZero(result.todayEarned ?? result.tasks?.todayEarned)
  if (!result.hadPending) return `今日任务已完成，已领 ${todayEarned} 积分（每日 0 点重置）`
  const parts = []
  if (result.completed.length > 0) parts.push(`完成 ${result.completed.length} 个任务`)
  if (result.earned > 0) parts.push(`新增 ${result.earned} 积分`)
  if (result.failed.length > 0) parts.push(`失败：${result.failed.map((item) => `${item.name || item.taskId}（${item.reason}）`).join("；")}`)
  if (result.skipped.length > 0) parts.push(`跳过：${result.skipped.map((item) => `${item.name || item.taskId}（${item.reason}）`).join("；")}`)
  if (result.completed.length > 0) parts.push(`今日累计 ${todayEarned} 积分`)
  return parts.join("；") || `今日任务已完成，已领 ${todayEarned} 积分（每日 0 点重置）`
}

export const _internal = Object.freeze({
  normalizeTask,
  isTaskCompleted,
  artifactOf,
})
