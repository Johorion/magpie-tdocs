import test from "node:test"
import assert from "node:assert/strict"
import TdocsPlugin from "../index.mjs"
import { PPT_TASK_TIMEOUT_MS, RUN_TASKS_ACTION_ID } from "../src/tasks.mjs"
import { completeTask, isTaskCompleted, listTasks, runTasks, taskResultMessage } from "../src/tasks.mjs"

const CREDENTIAL = { cookie: "uid=1; uid_key=2; utype=qq; TOK=0123456789abcdef", uid: "1", uidKey: "2", utype: "qq" }

function task(id, status, name = `task-${id}`, points = 20) {
  return { task_id: id, name, description: `${name} 描述`, points, status, completed_count: status === 2 ? 1 : 0, max_count: 1 }
}

function taskListBody(tasks, { todayEarned = 0, dailyEarned = 0, dailyLimit = 100, newly = [] } = {}) {
  return {
    retcode: 0,
    msg: "成功",
    result: {
      task_groups: [{ type: 1, title: "每日任务", tasks }],
      daily_earned_points: dailyEarned,
      daily_points_limit: dailyLimit,
      today_task_earned_points: todayEarned,
      newly_completed_task_ids: newly,
    },
  }
}

function sseBody(events) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")
}

function sseResponse(events) {
  return new Response(sseBody(events), { status: 200, headers: { "content-type": "text/event-stream" } })
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })
}

function authOf() {
  return { access: JSON.stringify(CREDENTIAL) }
}

test("listTasks 归一任务组与统计字段", async () => {
  let seen = null
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), method: init?.method }
    return jsonResponse(taskListBody([
      task(2, 2),
      task(3, 1),
      task(5, 2),
    ], { todayEarned: 40, dailyEarned: 40, dailyLimit: 100, newly: [2] }))
  }
  const listed = await listTasks(CREDENTIAL, { fetchImpl })
  assert.equal(seen.method, "GET")
  assert.match(seen.url, /\/api\/v6\/promotion\/ai-task\/list/)
  assert.match(seen.url, /xsrf=0123456789abcdef/)
  assert.equal(listed.groups.length, 1)
  assert.equal(listed.groups[0].title, "每日任务")
  assert.deepEqual(listed.groups[0].tasks.map((item) => item.taskId), [2, 3, 5])
  assert.equal(isTaskCompleted(listed.groups[0].tasks[0]), true)
  assert.equal(isTaskCompleted(listed.groups[0].tasks[1]), false)
  assert.equal(listed.todayEarned, 40)
  assert.equal(listed.dailyLimit, 100)
  assert.deepEqual(listed.newlyCompleted, [2])
})

test("PPT 任务超时不少于 300 秒", () => {
  assert.ok(PPT_TASK_TIMEOUT_MS >= 300000)
})

test("task_id 分派：2 发问候、3 发 PPT、4 先建文档再总结、未知跳过", async () => {
  const chatBodies = []
  const chatEvents = (text) => [
    { type: "TEXT_MESSAGE_CONTENT", delta: text },
    { type: "RUN_FINISHED" },
  ]
  let chatCount = 0
  const fetchImpl = async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path !== "/api/v6/agentgateway/chat") return new Response("not found", { status: 404 })
    chatBodies.push(JSON.parse(init.body))
    chatCount += 1
    if (chatCount === 3) {
      return sseResponse([
        {
          type: "CUSTOM",
          name: "ARTIFACTS",
          value: { artifacts: [{ file_id: "f1", title: "任务测试文档", url: "https://doc.example/f1", mime_type: "application/vnd.tdocs-apps.doc" }] },
        },
      ])
    }
    return sseResponse(chatEvents(`输出 ${chatCount}`))
  }
  const outcomes = []
  outcomes.push(await completeTask({ taskId: 2, name: "AI 问答", points: 20 }, CREDENTIAL, { fetchImpl }))
  outcomes.push(await completeTask({ taskId: 3, name: "生成 PPT", points: 20 }, CREDENTIAL, { fetchImpl }))
  outcomes.push(await completeTask({ taskId: 4, name: "解析文档", points: 10 }, CREDENTIAL, { fetchImpl }))
  outcomes.push(await completeTask({ taskId: 9, name: "未知任务", points: 0 }, CREDENTIAL, { fetchImpl }))
  assert.deepEqual(outcomes.map((outcome) => outcome.status), ["completed", "completed", "completed", "skipped"])
  assert.match(outcomes[3].reason, /未知任务 9/)
  assert.equal(chatBodies[0].messages[0].content_parts[0].text, "你好")
  assert.equal(chatBodies[1].messages[0].content_parts[0].text, "帮我生成一份 5 页的 PPT，主题是季度项目复盘")
  assert.match(chatBodies[2].messages[0].content_parts[0].text, /创建一篇简短的在线文档/)
  assert.equal(chatBodies[3].messages[0].content_parts[0].type, "online_doc")
  assert.equal(chatBodies[3].messages[0].content_parts[0].online_doc.file_id, "f1")
  assert.equal(chatBodies[3].messages[0].content_parts[1].text, "请总结这份文档的主要内容。")
})

test("单个任务失败不阻断其它任务，ack 被调用", async () => {
  const paths = []
  let listCalls = 0
  const fetchImpl = async (url, init) => {
    const path = new URL(String(url)).pathname
    paths.push(`${init?.method} ${path}`)
    if (path === "/api/v6/promotion/ai-task/list") {
      listCalls += 1
      return jsonResponse(taskListBody([task(2, 1), task(3, 1)], { todayEarned: listCalls === 1 ? 10 : 50 }))
    }
    if (path === "/v2/vipcenter/aitoken/ack") return jsonResponse({ retcode: 0 })
    if (path === "/api/v6/agentgateway/chat") {
      const body = JSON.parse(init.body)
      if (body.messages[0].content_parts[0].text === "你好") throw new Error("network down")
      return sseResponse([{ type: "TEXT_MESSAGE_CONTENT", delta: "PPT 完成" }, { type: "RUN_FINISHED" }])
    }
    return new Response("not found", { status: 404 })
  }
  const result = await runTasks(CREDENTIAL, { fetchImpl })
  assert.equal(result.completed.length, 1)
  assert.equal(result.completed[0].taskId, 3)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].taskId, 2)
  assert.equal(result.earned, 40)
  assert.equal(result.todayEarned, 50)
  assert.equal(result.dailyLimit, 100)
  assert.ok(paths.includes("POST /v2/vipcenter/aitoken/ack"))
})

test("taskResultMessage 无待办显示今日已领与 0 点重置，有完成附今日累计", () => {
  const idle = taskResultMessage({
    completed: [],
    failed: [],
    skipped: [],
    earned: 0,
    todayEarned: 60,
    dailyLimit: 100,
    hadPending: false,
  })
  assert.equal(idle, "今日任务已完成，已领 60 积分（每日 0 点重置）")
  const finished = taskResultMessage({
    completed: [{ taskId: 3, name: "生成 PPT" }],
    failed: [],
    skipped: [],
    earned: 40,
    todayEarned: 60,
    dailyLimit: 100,
    hadPending: true,
  })
  assert.match(finished, /完成 1 个任务/)
  assert.match(finished, /新增 40 积分/)
  assert.match(finished, /今日累计 60 积分/)
})

test("checkin 有新增积分或今日已领返回 claimed，接口失败抛错", async () => {
  let listCalls = 0
  const successFetch = async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === "/api/v6/promotion/ai-task/list") {
      listCalls += 1
      const tasks = listCalls === 1 ? [task(2, 1)] : [task(2, 2)]
      return jsonResponse(taskListBody(tasks, { todayEarned: listCalls === 1 ? 10 : 30, newly: [2] }))
    }
    if (path === "/v2/vipcenter/aitoken/ack") return jsonResponse({ retcode: 0 })
    if (path === "/api/v6/agentgateway/chat") return sseResponse([{ type: "TEXT_MESSAGE_CONTENT", delta: "你好" }, { type: "RUN_FINISHED" }])
    return new Response("not found", { status: 404 })
  }
  const plugin = await TdocsPlugin({}, { fetch: successFetch })
  const claimed = await plugin.auth.checkin(authOf)
  assert.equal(claimed.outcome, "claimed")
  assert.equal(claimed.credit, 20)
  assert.match(claimed.message, /完成 1 个任务/)
  assert.match(claimed.message, /新增 20 积分/)
  assert.match(claimed.message, /今日累计 30 积分/)

  const noPendingFetch = async (url) => {
    const path = new URL(String(url)).pathname
    if (path === "/api/v6/promotion/ai-task/list") return jsonResponse(taskListBody([task(2, 2)], { todayEarned: 30 }))
    if (path === "/v2/vipcenter/aitoken/ack") return jsonResponse({ retcode: 0 })
    return new Response("not found", { status: 404 })
  }
  const donePlugin = await TdocsPlugin({}, { fetch: noPendingFetch })
  const done = await donePlugin.auth.checkin(authOf)
  assert.equal(done.outcome, "claimed")
  assert.equal(done.credit, 30)
  assert.equal(done.message, "今日任务已完成，已领 30 积分（每日 0 点重置）")

  const failingFetch = async () => {
    throw new Error("network down")
  }
  const failingPlugin = await TdocsPlugin({}, { fetch: failingFetch })
  await assert.rejects(() => failingPlugin.auth.checkin(authOf), /network down/)
})

test("run-tasks 动作执行并返回 message，未知动作返回说明", async () => {
  const fetchImpl = async (url) => {
    const path = new URL(String(url)).pathname
    if (path === "/api/v6/promotion/ai-task/list") return jsonResponse(taskListBody([task(5, 2)], { todayEarned: 20 }))
    if (path === "/v2/vipcenter/aitoken/ack") return jsonResponse({ retcode: 0 })
    return new Response("not found", { status: 404 })
  }
  const plugin = await TdocsPlugin({}, { fetch: fetchImpl })
  const action = await plugin.auth.action(authOf, null, { id: RUN_TASKS_ACTION_ID })
  assert.equal(action.message, "今日任务已完成，已领 20 积分（每日 0 点重置）")
  const unknown = await plugin.auth.action(authOf, null, { id: "unknown" })
  assert.match(unknown.message, /未知动作/)
})

test("动作开关打开时 usage 返回导出与做任务两个动作", async () => {
  const fetchImpl = async (url) => {
    const path = new URL(String(url)).pathname
    if (path === "/v2/vipcenter/aitoken/get-v2") {
      return jsonResponse({ retcode: 0, result: { documentTask: { remainingDisplay: "1.00" } } })
    }
    return jsonResponse({ retcode: 0, result: {} })
  }
  const plugin = await TdocsPlugin({ magpie: { cardActions: true } }, { fetch: fetchImpl })
  const usage = await plugin.auth.usage(authOf)
  assert.deepEqual(usage.actions.map((action) => action.id), ["export-accounts", "run-tasks"])
})
