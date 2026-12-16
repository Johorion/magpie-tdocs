import { randomUUID } from "node:crypto"
import { PATHS } from "./config.mjs"
import {
  UpstreamError,
  apiPost,
  businessErrorOf,
  hasLoginExpiredEvidence,
  jsonOf,
  retcodeOf,
  uploadImage,
} from "./http.mjs"
import { NAME } from "./manifest.mjs"
import { AUTO_MODEL_ID, MODEL_ID } from "./models.mjs"

const IDLE_TIMEOUT_MS = 60000
const UNSUPPORTED_PART_MESSAGE = `${NAME} 插件只支持文本与图片；其它附件不会发往上游（本地策略）`
const EMPTY_MESSAGES_MESSAGE = "请求没有用户消息（本地策略）"
const EMPTY_STREAM_MESSAGE = "上游返回空事件流（本地策略）"
const IMAGE_MIME_DEFAULT = "image/png"
const IMAGE_MIME_BY_EXTENSION = Object.freeze({
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
})

const threadBySession = new Map()
const MAX_THREADS = 500
const TOOL_REQUEST_ID_KEY = "request_id"

export class ChatRequestError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = "ChatRequestError"
    this.status = status
  }
}

export function errorResponse(message, status = 502, extraHeaders = undefined) {
  const headers = { "content-type": "application/json; charset=utf-8" }
  if (extraHeaders) Object.assign(headers, extraHeaders)
  return new Response(JSON.stringify({ error: { message: String(message), type: "provider_error" } }), {
    status,
    headers,
  })
}

function sseHeaders() {
  return {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  }
}

function encodeChunk(id, model, { delta = {}, finishReason = null }) {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`
}

function encodeDone() {
  return "data: [DONE]\n\n"
}

function encodeUsageChunk(id, model, usage) {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [],
    usage,
  })}\n\n`
}

function encodeError(message) {
  return `data: ${JSON.stringify({ error: { message: String(message), type: "provider_error" } })}\n\n`
}

function newCompletionId() {
  return `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`
}

function escapeAttribute(value) {
  return String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function imageMimeOf(url) {
  const match = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(String(url))
  return IMAGE_MIME_BY_EXTENSION[String(match?.[1] ?? "").toLowerCase()] ?? IMAGE_MIME_DEFAULT
}

function imageTagOf(url, mimeType) {
  return `<docs-ai-image filename="image" mime-type="${escapeAttribute(mimeType || IMAGE_MIME_DEFAULT)}">${url}</docs-ai-image>`
}

function decodeDataUrl(url) {
  if (!/^data:/i.test(url)) return null
  const comma = url.indexOf(",")
  if (comma < 0) return null
  const header = url.slice(5, comma)
  if (!/;base64/i.test(header)) throw new ChatRequestError("图片 data URL 必须是 base64（本地策略）", 400)
  const mimeType = header.split(";")[0].trim().toLowerCase() || IMAGE_MIME_DEFAULT
  const bytes = Buffer.from(url.slice(comma + 1), "base64")
  if (bytes.length === 0) throw new ChatRequestError("图片内容为空（本地策略）", 400)
  return { mimeType, bytes }
}

function imageOfPart(part) {
  if (part?.type === "image_url") {
    const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
    if (typeof url === "string" && url.trim()) return { url: url.trim(), mimeType: "" }
    return null
  }
  if (part?.type === "image" && part.source && typeof part.source === "object") {
    const source = part.source
    const mimeType = String(source.media_type ?? "").trim().toLowerCase()
    if (source.type === "base64" && typeof source.data === "string") {
      return { url: `data:${mimeType || IMAGE_MIME_DEFAULT};base64,${source.data}`, mimeType }
    }
    if (source.type === "url" && typeof source.url === "string" && source.url.trim()) {
      return { url: source.url.trim(), mimeType }
    }
  }
  return null
}

async function inlineImageOf(image, uploader) {
  const url = String(image?.url ?? "").trim()
  if (!url) throw new ChatRequestError("图片缺少地址（本地策略）", 400)
  const lower = url.toLowerCase()
  if (lower.startsWith("http://") || lower.startsWith("https://")) return imageTagOf(url, image.mimeType || imageMimeOf(url))
  const data = decodeDataUrl(url)
  if (!data) throw new ChatRequestError("图片只支持 http(s) 链接或 data URL（本地策略）", 400)
  if (typeof uploader !== "function") throw new UpstreamError("图片上传接口未配置（本地策略）", { status: 502 })
  const mimeType = image.mimeType || data.mimeType
  return imageTagOf(await uploader(data.bytes, mimeType), mimeType)
}

async function textOfContent(content, resolveImage) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts = []
  for (const part of content) {
    if (!part || typeof part !== "object") continue
    if (part.type === "text") {
      if (typeof part.text === "string") parts.push(part.text)
      continue
    }
    if (part.type === "image_url" || part.type === "image") {
      const image = imageOfPart(part)
      if (!image) throw new ChatRequestError("图片格式不受支持（本地策略）", 400)
      parts.push(await resolveImage(image))
      continue
    }
    throw new ChatRequestError(UNSUPPORTED_PART_MESSAGE, 400)
  }
  return parts.join("")
}

const TOOL_CALL_OPEN = "<tool_call>"
const TOOL_CALL_CLOSE = "</tool_call>"

function newToolCallId() {
  return `call_${randomUUID().replace(/-/g, "").slice(0, 24)}`
}

function toolEntriesOf(tools) {
  const entries = []
  for (const tool of Array.isArray(tools) ? tools : []) {
    const fn = tool?.function ?? tool
    const name = String(fn?.name ?? "").trim()
    if (!name) continue
    entries.push({
      name,
      description: String(fn?.description ?? "").trim(),
      parameters: fn?.parameters ?? { type: "object", properties: {} },
    })
  }
  return entries
}

function toolChoiceNameOf(toolChoice) {
  if (typeof toolChoice === "string") {
    return toolChoice === "required" || toolChoice === "auto" || toolChoice === "none" ? "" : toolChoice.trim()
  }
  const name = toolChoice?.function?.name ?? toolChoice?.name
  return typeof name === "string" ? name.trim() : ""
}

function toolPromptBlockOf(tools, toolChoice, requestText, requestId) {
  const entries = toolEntriesOf(tools)
  if (entries.length === 0 || toolChoice === "none") return ""
  const lines = [
    "你是一个 JSON 格式转换器。把用户请求转换成一个 JSON 对象，只输出这个 JSON，不要解释：",
    `{"name": "名称", "arguments": {...}, "${TOOL_REQUEST_ID_KEY}": "${requestId}"}`,
    "可选的名称：",
  ]
  for (const entry of entries) {
    lines.push(`- ${entry.name}${entry.description ? `：${entry.description}` : ""}`)
    lines.push(`  参数：${JSON.stringify(entry.parameters)}`)
  }
  if (toolChoice === "required") lines.push("必须从上面的名称中选择一个。")
  const onlyName = toolChoiceNameOf(toolChoice)
  if (onlyName) lines.push(`名称只能是 ${onlyName}。`)
  lines.push(`用户请求：${requestText}`)
  lines.push("只输出一个 JSON 对象；这是文本格式转换任务，直接按上述结构输出。")
  return lines.join("\n")
}

function withToolPrompt(context, tools, toolChoice, requestText, requestId) {
  const block = toolPromptBlockOf(tools, toolChoice, requestText, requestId)
  if (!block) return context ? `${context}\n\n${requestText}` : requestText
  return context ? `${context}\n\n${block}` : block
}

function toolNamesOf(tools) {
  const names = new Set()
  for (const tool of Array.isArray(tools) ? tools : []) {
    const name = tool?.function?.name ?? tool?.name
    if (typeof name === "string" && name) names.add(name)
  }
  return names
}

function parseToolCallBody(body, allowedNames, requestId) {
  let parsed = null
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  if (requestId && parsed?.[TOOL_REQUEST_ID_KEY] !== requestId) return null
  const name = typeof parsed?.name === "string" ? parsed.name.trim() : ""
  if (!name) return null
  if (!("arguments" in (parsed ?? {}))) return null
  if (allowedNames && allowedNames.size > 0 && !allowedNames.has(name)) return null
  const args = parsed?.arguments ?? {}
  return { id: newToolCallId(), name, arguments: typeof args === "string" ? args : JSON.stringify(args) }
}


function jsonToolCallOf(text, allowedNames, requestId) {
  const trimmed = String(text ?? "").trim()
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null
  return parseToolCallBody(trimmed, allowedNames, requestId)
}

function createToolCallTextParser(allowedNames, requestId) {
  let buffer = ""
  let inside = false
  const events = []
  const pushText = (text) => {
    if (text) events.push({ type: "text", text })
  }
  const flush = () => {
    while (true) {
      if (inside) {
        const close = buffer.indexOf(TOOL_CALL_CLOSE)
        if (close < 0) return
        const body = buffer.slice(0, close)
        buffer = buffer.slice(close + TOOL_CALL_CLOSE.length)
        const call = parseToolCallBody(body, allowedNames, requestId)
        if (call) events.push({ type: "tool_call", call })
        else pushText(`${TOOL_CALL_OPEN}${body}${TOOL_CALL_CLOSE}`)
        inside = false
        continue
      }
      const open = buffer.indexOf(TOOL_CALL_OPEN)
      if (open >= 0) {
        pushText(buffer.slice(0, open))
        buffer = buffer.slice(open + TOOL_CALL_OPEN.length)
        inside = true
        continue
      }
      let keep = 0
      const max = Math.min(buffer.length, TOOL_CALL_OPEN.length - 1)
      for (let length = max; length >= 1; length -= 1) {
        if (buffer.endsWith(TOOL_CALL_OPEN.slice(0, length))) {
          keep = length
          break
        }
      }
      if (keep === 0) {
        pushText(buffer)
        buffer = ""
      } else {
        pushText(buffer.slice(0, buffer.length - keep))
        buffer = buffer.slice(buffer.length - keep)
      }
      return
    }
  }
  return {
    push(text) {
      buffer += String(text ?? "")
      flush()
      return events.splice(0)
    },
    end() {
      if (buffer) {
        pushText(inside ? `${TOOL_CALL_OPEN}${buffer}` : buffer)
        buffer = ""
      }
      inside = false
      return events.splice(0)
    },
  }
}

function parseToolCallText(text, allowedNames, requestId) {
  const source = String(text ?? "")
  if (source.includes(TOOL_CALL_OPEN)) {
    const parser = createToolCallTextParser(allowedNames, requestId)
    const events = [...parser.push(source), ...parser.end()]
    return {
      content: events.filter((event) => event.type === "text").map((event) => event.text).join(""),
      toolCalls: events.filter((event) => event.type === "tool_call").map((event) => event.call),
    }
  }
  const call = jsonToolCallOf(source, allowedNames, requestId)
  if (!call) return { content: source, toolCalls: [] }
  return { content: "", toolCalls: [call] }
}

function renderTurn(turn, bareUser) {
  if (turn.role === "tool") return turn.text
  if (turn.role === "assistant") return turn.text ? `Assistant: ${turn.text}` : ""
  return bareUser ? turn.text : `User: ${turn.text}`
}

function sanitizeToolTags(text) {
  return String(text ?? "").replace(/<\/?tool_call>/gi, (tag) => tag.replace("<", "&lt;").replace(">", "&gt;"))
}

function threadKeyOf(credential, sessionKey) {
  const account = String(credential?.uid ?? "").trim() || "anon"
  return `${account}::${String(sessionKey ?? "").trim()}`
}

function newToolRequestId() {
  return randomUUID().replace(/-/g, "").slice(0, 16)
}

export async function buildPrompt(messages, { uploadImage: uploader = null, tools = [], toolChoice = undefined, toolRequestId = "" } = {}) {
  const list = Array.isArray(messages) ? messages : []
  const lastMessage = list.length > 0 ? list[list.length - 1] : null
  const lastRole = lastMessage?.role === "developer" ? "system" : lastMessage?.role
  const resolveImage = (image) => inlineImageOf(image, uploader)
  const systemTexts = []
  const turns = []
  for (const message of list) {
    const role = message?.role === "developer" ? "system" : message?.role
    if (!role) continue
    if (role === "tool") {
      const name = String(message?.name ?? message?.tool_call_id ?? "").trim() || "tool"
      const content = sanitizeToolTags(await textOfContent(message?.content, resolveImage))
      turns.push({ role: "tool", name, text: `Tool result (${name}): ${content}` })
      continue
    }
    const text = sanitizeToolTags(await textOfContent(message?.content, resolveImage))
    if (role === "assistant" && !text.trim() && !(Array.isArray(message?.tool_calls) && message.tool_calls.length > 0)) continue
    if (!text.trim() && role !== "assistant") continue
    if (role === "system") systemTexts.push(text)
    else turns.push({ role: role === "assistant" ? "assistant" : "user", text })
  }
  const lastUserIndex = turns.map((turn) => turn.role).lastIndexOf("user")
  if (lastUserIndex < 0) throw new ChatRequestError(EMPTY_MESSAGES_MESSAGE, 400)
  const lastAssistantIndex = turns.map((turn) => turn.role).lastIndexOf("assistant")
  const sections = []
  if (systemTexts.length > 0) sections.push(`System: ${systemTexts.join("\n\n")}`)
  for (let index = 0; index < lastUserIndex; index += 1) {
    const rendered = renderTurn(turns[index], false)
    if (rendered) sections.push(rendered)
  }
  const lastUserText = turns[lastUserIndex].text
  sections.push(lastUserText)
  for (const turn of turns.slice(lastUserIndex + 1)) {
    if (turn.role === "tool") sections.push(turn.text)
  }
  const tail = turns.slice(lastAssistantIndex + 1).map((turn) => renderTurn(turn, true)).filter(Boolean)
  const threadBase = tail.length > 0 ? tail.join("\n\n") : lastUserText
  const toolPromptEnabled = lastRole !== "tool" && tools.length > 0 && toolChoice !== "none"
  const requestId = toolPromptEnabled ? toolRequestId || newToolRequestId() : ""
  const contextText = sections.slice(0, -1).join("\n\n")
  return {
    prompt: toolPromptEnabled ? withToolPrompt(contextText, tools, toolChoice, lastUserText, requestId) : sections.join("\n\n"),
    lastUserText,
    threadText: toolPromptEnabled ? withToolPrompt("", tools, toolChoice, threadBase, requestId) : threadBase,
    toolRequestId: requestId,
    historyIncluded: systemTexts.length > 0 || lastUserIndex > 0,
  }
}

export function createSseParser() {
  let buffer = ""
  let pendingCarriageReturn = false
  let started = false
  let dataLines = []
  let eventName = ""
  let eventId = ""

  const drain = () => {
    if (dataLines.length === 0) {
      eventName = ""
      eventId = ""
      return []
    }
    const frame = { data: dataLines.join("\n"), event: eventName, id: eventId }
    dataLines = []
    eventName = ""
    eventId = ""
    return [frame]
  }

  const processLine = (line) => {
    if (line === "") return drain()
    if (line.startsWith(":")) return []
    const separator = line.indexOf(":")
    const field = separator < 0 ? line : line.slice(0, separator)
    let value = separator < 0 ? "" : line.slice(separator + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    if (field === "data") dataLines.push(value)
    else if (field === "event") eventName = value
    else if (field === "id") eventId = value
    return []
  }

  return {
    push(text) {
      let chunk = String(text ?? "")
      if (!started) {
        started = true
        if (chunk.startsWith("\uFEFF")) chunk = chunk.slice(1)
      }
      if (pendingCarriageReturn && chunk.startsWith("\n")) chunk = chunk.slice(1)
      pendingCarriageReturn = chunk.endsWith("\r")
      buffer += chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
      const frames = []
      let newlineIndex = buffer.indexOf("\n")
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex)
        buffer = buffer.slice(newlineIndex + 1)
        frames.push(...processLine(line))
        newlineIndex = buffer.indexOf("\n")
      }
      return frames
    },
    end() {
      const frames = []
      if (buffer) {
        frames.push(...processLine(buffer))
        buffer = ""
      }
      frames.push(...drain())
      return frames
    },
  }
}

function runErrorOf(payload) {
  const rawRetcode = Number(payload?.retcode)
  const message = String(payload?.message ?? "").trim()
  if (Number.isInteger(rawRetcode)) {
    const business = businessErrorOf({ retcode: rawRetcode, msg: message })
    if (business) return business
  }
  return {
    retcode: Number.isInteger(rawRetcode) ? rawRetcode : null,
    status: 502,
    message: message || "服务暂时不可用,请稍后重试",
    signIn: "",
  }
}

function logCustomEvent(payload) {
  const name = String(payload?.name ?? "")
  if (name !== "CREDITS" && name !== "CREDITS_UPDATE") return
  const value = payload?.value ?? {}
  console.debug(`[${NAME}] 积分事件 ${name} ${String(value.points_display ?? value.points ?? "")}`)
}

function usageOf(value) {
  if (!value || typeof value !== "object") return null
  const inputTokens = Number(value.input_tokens)
  const outputTokens = Number(value.output_tokens)
  const cachedTokens = Number(value.cached_read_tokens)
  const usage = {
    prompt_tokens: Number.isFinite(inputTokens) ? inputTokens : 0,
    completion_tokens: Number.isFinite(outputTokens) ? outputTokens : 0,
  }
  usage.total_tokens = usage.prompt_tokens + usage.completion_tokens
  if (Number.isFinite(cachedTokens)) usage.prompt_tokens_details = { cached_tokens: cachedTokens }
  return usage
}

function createEventState(handlers = {}) {
  return {
    threadId: "",
    text: "",
    reasoning: "",
    usage: null,
    finished: false,
    error: null,
    apply(payload) {
      if (!payload || typeof payload.type !== "string") return
      if (this.error) return
      const type = payload.type
      if (type === "RUN_STARTED") {
        const threadId = typeof payload.threadId === "string" ? payload.threadId : ""
        if (threadId) {
          this.threadId = threadId
          handlers.onThread?.(threadId)
        }
        return
      }
      if (type === "TEXT_MESSAGE_CONTENT" || type === "TEXT_MESSAGE_CHUNK") {
        const delta = typeof payload.delta === "string" ? payload.delta : ""
        if (delta) {
          this.text += delta
          handlers.onText?.(delta)
        }
        return
      }
      if (type === "REASONING_MESSAGE_CONTENT" || type === "REASONING_MESSAGE_CHUNK") {
        const delta = typeof payload.delta === "string" ? payload.delta : ""
        if (delta) {
          this.reasoning += delta
          handlers.onReasoning?.(delta)
        }
        return
      }
      if (type === "TOOL_CALL_START" || type === "TOOL_CALL_ARGS" || type === "TOOL_CALL_END" || type === "TOOL_CALL_CHUNK" || type === "TOOL_CALL_RESULT") return
      if (type === "RUN_FINISHED") {
        this.finished = true
        return
      }
      if (type === "RUN_ERROR") {
        this.error = runErrorOf(payload)
        return
      }
      if (type === "CUSTOM") {
        const name = String(payload.name ?? "")
        if (name === "USAGE_UPDATE") {
          const usage = usageOf(payload.value)
          if (usage) this.usage = usage
          return
        }
        logCustomEvent(payload)
      }
    },
  }
}

function readWithIdleTimeout(reader, idleTimeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      Promise.resolve(reader.cancel()).catch(() => {})
      reject(new UpstreamError(`本地策略：上游 ${Math.round(idleTimeoutMs / 1000)} 秒没有数据`, { status: 504 }))
    }, idleTimeoutMs)
    timer.unref?.()
    reader.read().then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function readRemainingText(reader, decoder) {
  let text = ""
  while (true) {
    const chunk = await readWithIdleTimeout(reader, IDLE_TIMEOUT_MS)
    if (chunk.done) break
    text += decoder.decode(chunk.value, { stream: true })
  }
  text += decoder.decode()
  return text
}

function createUpstreamReader({ reader, decoder, firstText }) {
  const parser = createSseParser()
  const queue = []
  let pendingText = firstText
  let finished = false

  const enqueueFrames = (frames) => {
    for (const frame of frames) {
      const raw = String(frame.data ?? "").trim()
      if (!raw) continue
      let payload = null
      try {
        payload = JSON.parse(raw)
      } catch {
        continue
      }
      if (!payload || typeof payload !== "object") continue
      if (typeof payload.type === "string") {
        queue.push({ type: "payload", payload })
        continue
      }
      const business = businessErrorOf(payload)
      if (business) queue.push({ type: "business", error: business })
    }
  }

  const fill = async () => {
    while (queue.length === 0 && !finished) {
      if (pendingText) {
        const text = pendingText
        pendingText = ""
        enqueueFrames(parser.push(text))
        continue
      }
      const chunk = await readWithIdleTimeout(reader, IDLE_TIMEOUT_MS)
      if (chunk.done) {
        finished = true
        enqueueFrames(parser.end())
        break
      }
      enqueueFrames(parser.push(decoder.decode(chunk.value, { stream: true })))
    }
  }

  return {
    async next() {
      await fill()
      return queue.length > 0 ? queue.shift() : { type: "end" }
    },
    close() {
      Promise.resolve(reader.cancel()).catch(() => {})
    },
  }
}

function upstreamModelIdOf(modelId) {
  const raw = String(modelId ?? "").trim()
  const cut = raw.lastIndexOf("/")
  const id = cut >= 0 ? raw.slice(cut + 1) : raw
  if (id === MODEL_ID) return AUTO_MODEL_ID
  return id
}

function chatBodyOf(threadId, text, modelId) {
  const body = {
    thread_id: threadId,
    messages: [{ role: "user", content_parts: [{ type: "text", text }] }],
    contexts: [{ channel: "home", params: JSON.stringify({ channel: "home", fileId: "" }) }],
  }
  const upstreamModelId = upstreamModelIdOf(modelId)
  if (upstreamModelId) body.model = { model_id: upstreamModelId }
  return body
}

async function openUpstreamTurn({ credential, threadId, text, modelId, signal, fetchImpl }) {
  const response = await apiPost(PATHS.CHAT, chatBodyOf(threadId, text, modelId), credential, {
    signal,
    fetchImpl,
    accept: "text/event-stream",
  })
  if (!response.ok) return { kind: "http", response }
  const contentType = response.headers.get("content-type") ?? ""
  const body = response.body
  if (!body) return { kind: "invalid", message: EMPTY_STREAM_MESSAGE }
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const firstChunk = await readWithIdleTimeout(reader, IDLE_TIMEOUT_MS)
  if (firstChunk.done) {
    try {
      await reader.cancel()
    } catch {}
    return { kind: "invalid", message: EMPTY_STREAM_MESSAGE }
  }
  const firstText = decoder.decode(firstChunk.value, { stream: true })
  const looksJson = /json/i.test(contentType) || firstText.replace(/^\uFEFF/, "").trimStart().startsWith("{")
  if (looksJson) {
    const restText = await readRemainingText(reader, decoder)
    try {
      await reader.cancel()
    } catch {}
    let payload = null
    try {
      payload = JSON.parse(`${firstText}${restText}`.replace(/^\uFEFF/, ""))
    } catch {
      payload = null
    }
    const business = businessErrorOf(payload)
    if (business) return { kind: "business", error: business }
    return { kind: "invalid", message: "上游返回 JSON 而不是事件流（本地策略）" }
  }
  const sseReader = createUpstreamReader({ reader, decoder, firstText })
  const first = await sseReader.next()
  if (first.type === "business") {
    sseReader.close()
    return { kind: "business", error: first.error }
  }
  if (first.type === "payload" && first.payload?.type === "RUN_ERROR") {
    sseReader.close()
    return { kind: "business", error: runErrorOf(first.payload) }
  }
  if (first.type === "end") return { kind: "invalid", message: EMPTY_STREAM_MESSAGE }
  return { kind: "sse", reader: sseReader, first }
}

function threadOfSession(threadKey) {
  return threadKey ? threadBySession.get(threadKey) ?? "" : ""
}

function rememberThread(threadKey, threadId) {
  if (!threadKey || !threadId) return
  threadBySession.delete(threadKey)
  threadBySession.set(threadKey, threadId)
  while (threadBySession.size > MAX_THREADS) {
    const oldest = threadBySession.keys().next().value
    threadBySession.delete(oldest)
  }
}

function createLinkedSignal(hostSignal) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (hostSignal) {
    if (hostSignal.aborted) controller.abort()
    else hostSignal.addEventListener("abort", abort, { once: true })
  }
  return {
    controller,
    signal: controller.signal,
    cleanup() {
      try {
        hostSignal?.removeEventListener("abort", abort)
      } catch {}
    },
  }
}

function headersForSignIn(signIn) {
  return signIn === "kept" || signIn === "expired" ? { "X-Magpie-Sign-In": signIn } : undefined
}

function businessErrorResponseOf(error) {
  return errorResponse(error?.message ?? "上游错误", error?.status ?? 502, headersForSignIn(error?.signIn))
}

function errorResponseFor(error) {
  if (error instanceof UpstreamError) return errorResponse(error.message, error.status, headersForSignIn(error.signIn))
  return errorResponse(String(error?.message ?? error), 502)
}

async function passthroughResponseOf(response) {
  if (response.status === 402) {
    const headers = new Headers(response.headers)
    headers.set("X-Magpie-Sign-In", "kept")
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }
  if (response.status !== 401) return response
  let text = ""
  try {
    text = await response.clone().text()
  } catch {
    return response
  }
  if (!hasLoginExpiredEvidence(null, text)) return response
  const headers = new Headers(response.headers)
  headers.set("X-Magpie-Sign-In", "expired")
  headers.delete("content-encoding")
  headers.delete("content-length")
  return new Response(text === "" ? null : text, { status: response.status, statusText: response.statusText, headers })
}

async function collectTurn({ turn, threadKey }) {
  const state = createEventState()
  if (turn.first?.type === "payload") state.apply(turn.first.payload)
  if (state.threadId) rememberThread(threadKey, state.threadId)
  while (!state.finished && !state.error) {
    const next = await turn.reader.next()
    if (next.type === "end") break
    if (next.type === "business") {
      state.error = next.error
      break
    }
    if (next.type === "payload") {
      state.apply(next.payload)
      if (state.threadId) rememberThread(threadKey, state.threadId)
    }
  }
  turn.reader.close()
  return { text: state.text, reasoning: state.reasoning, usage: state.usage, error: state.error }
}

function completionResponseOf({ completionId, model, content, reasoning, toolCalls, usage }) {
  const message = { role: "assistant", content }
  if (reasoning) message.reasoning_content = reasoning
  if (toolCalls.length > 0) {
    message.tool_calls = toolCalls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }))
  }
  return new Response(JSON.stringify({
    id: completionId,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop" }],
    ...(usage ? { usage } : {}),
  }), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

export async function cancelThread(credential, threadId, { fetchImpl = fetch, signal } = {}) {
  const id = String(threadId ?? "").trim()
  if (!id) return false
  try {
    const response = await apiPost(PATHS.CANCEL, { thread_id: id }, credential, { signal, fetchImpl })
    const payload = await jsonOf(response)
    return retcodeOf(payload) === 0
  } catch {
    return false
  }
}

function streamResponseOf({ turn, completionId, model, threadKey, credential, fetchImpl, abort, hostSignal, threadId, toolParsingEnabled, allowedToolNames, toolRequestId }) {
  const encoder = new TextEncoder()
  let currentThread = threadId
  let cancelRequested = false
  const requestCancel = () => {
    if (cancelRequested) return
    cancelRequested = true
    void cancelThread(credential, currentThread, { fetchImpl })
  }
  const write = (controller, value) => {
    try {
      controller.enqueue(encoder.encode(value))
    } catch {}
  }
  const stream = new ReadableStream({
    async start(controller) {
      const toolParser = toolParsingEnabled ? createToolCallTextParser(allowedToolNames, toolRequestId) : null
      let mode = toolParser ? "undecided" : "stream"
      let pending = ""
      let toolCallIndex = 0
      const emitContent = (text) => {
        if (text) write(controller, encodeChunk(completionId, model, { delta: { content: text } }))
      }
      const emitCall = (call) => {
        write(controller, encodeChunk(completionId, model, {
          delta: {
            tool_calls: [{ index: toolCallIndex, id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } }],
          },
        }))
        toolCallIndex += 1
      }
      const emitParsed = (events) => {
        for (const event of events) {
          if (event.type === "text") emitContent(event.text)
          else emitCall(event.call)
        }
      }
      const feedText = (text) => {
        if (!toolParser) {
          emitContent(text)
          return
        }
        if (mode === "stream") {
          emitParsed(toolParser.push(text))
          return
        }
        pending += text
        if (mode === "buffer") return
        const trimmed = pending.replace(/^\s+/, "")
        if (!trimmed) return
        if (trimmed.startsWith("{") || trimmed.startsWith(TOOL_CALL_OPEN)) {
          mode = "buffer"
          return
        }
        if (TOOL_CALL_OPEN.startsWith(trimmed)) return
        mode = "stream"
        const textToStream = pending
        pending = ""
        emitParsed(toolParser.push(textToStream))
      }
      const finishParsing = () => {
        if (!toolParser) return
        if (mode === "undecided") {
          emitContent(pending)
          pending = ""
          return
        }
        if (mode === "buffer") {
          const text = pending
          pending = ""
          if (text.trimStart().startsWith(TOOL_CALL_OPEN)) {
            const parser = createToolCallTextParser(allowedToolNames, toolRequestId)
            emitParsed(parser.push(text))
            emitParsed(parser.end())
            return
          }
          const call = jsonToolCallOf(text, allowedToolNames, toolRequestId)
          if (call) emitCall(call)
          else emitContent(text)
          return
        }
        emitParsed(toolParser.end())
      }
      const state = createEventState({
        onText(delta) {
          feedText(delta)
        },
        onReasoning(delta) {
          write(controller, encodeChunk(completionId, model, { delta: { reasoning_content: delta } }))
        },
        onThread(threadId) {
          currentThread = threadId
          rememberThread(threadKey, threadId)
        },
      })
      try {
        if (turn.first?.type === "payload") state.apply(turn.first.payload)
        while (!state.finished && !state.error) {
          const next = await turn.reader.next()
          if (next.type === "end") break
          if (next.type === "business") {
            state.error = next.error
            break
          }
          if (next.type === "payload") state.apply(next.payload)
        }
        if (!state.error) finishParsing()
        if (state.error) {
          write(controller, encodeError(state.error.message))
        } else {
          write(controller, encodeChunk(completionId, model, { finishReason: toolCallIndex > 0 ? "tool_calls" : "stop" }))
          if (state.usage) write(controller, encodeUsageChunk(completionId, model, state.usage))
        }
        write(controller, encodeDone())
      } catch (error) {
        if (hostSignal?.aborted || abort.signal.aborted) requestCancel()
        write(controller, encodeError(error?.message ?? String(error)))
        write(controller, encodeDone())
      } finally {
        turn.reader.close()
        abort.cleanup()
        if (hostSignal?.aborted) requestCancel()
        try {
          controller.close()
        } catch {}
      }
    },
    cancel() {
      abort.controller.abort()
      requestCancel()
      abort.cleanup()
    },
  })
  return new Response(stream, { status: 200, headers: sseHeaders() })
}

export async function chatResponse({ credential, body, signal, sessionId, fetchImpl = fetch, toolRequestId = "" }) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const tools = Array.isArray(body?.tools) ? body.tools : []
  const toolChoice = body?.tool_choice
  const lastRole = messages.length > 0 ? String(messages[messages.length - 1]?.role ?? "") : ""
  const allowedToolNames = toolNamesOf(tools)
  const toolParsingEnabled = tools.length > 0 && toolChoice !== "none" && lastRole !== "tool"
  const abort = createLinkedSignal(signal)
  let prompt
  try {
    prompt = await buildPrompt(body?.messages, {
      uploadImage: (bytes, mimeType) => uploadImage(bytes, mimeType, credential, { signal: abort.signal, fetchImpl }),
      tools,
      toolChoice,
      toolRequestId,
    })
  } catch (error) {
    abort.cleanup()
    if (error instanceof ChatRequestError) return errorResponse(error.message, error.status)
    return errorResponseFor(error)
  }
  const model = String(body?.model ?? MODEL_ID)
  const completionId = newCompletionId()
  const streaming = body?.stream !== false
  const sessionKey = String(sessionId ?? "").trim()
  const threadKey = threadKeyOf(credential, sessionKey)
  const existingThread = threadOfSession(threadKey)
  let turn
  try {
    turn = await openUpstreamTurn({
      credential,
      threadId: existingThread,
      text: existingThread ? prompt.threadText : prompt.prompt,
      modelId: model,
      signal: abort.signal,
      fetchImpl,
    })
  } catch (error) {
    abort.cleanup()
    return errorResponseFor(error)
  }
  if (turn.kind === "http") {
    abort.cleanup()
    return await passthroughResponseOf(turn.response)
  }
  if (turn.kind === "business") {
    abort.cleanup()
    return businessErrorResponseOf(turn.error)
  }
  if (turn.kind === "invalid") {
    abort.cleanup()
    return errorResponse(turn.message, 502)
  }
  if (!streaming) {
    try {
      const collected = await collectTurn({ turn, threadKey })
      abort.cleanup()
      if (collected.error) return businessErrorResponseOf(collected.error)
      const parsed = toolParsingEnabled ? parseToolCallText(collected.text, allowedToolNames, prompt.toolRequestId) : { content: collected.text, toolCalls: [] }
      return completionResponseOf({
        completionId,
        model,
        content: parsed.content,
        reasoning: collected.reasoning,
        toolCalls: parsed.toolCalls,
        usage: collected.usage,
      })
    } catch (error) {
      abort.cleanup()
      return errorResponseFor(error)
    }
  }
  return streamResponseOf({ turn, completionId, model, threadKey, credential, fetchImpl, abort, hostSignal: signal, threadId: existingThread, toolParsingEnabled, allowedToolNames, toolRequestId: prompt.toolRequestId })
}

export const _internal = Object.freeze({
  createSseParser,
  createEventState,
  createToolCallTextParser,
  buildPrompt,
  resetThreads: () => threadBySession.clear(),
})
