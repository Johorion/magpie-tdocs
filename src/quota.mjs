const UNIT = "积分"

const POOL_WINDOWS = Object.freeze([
  { field: "documentIdentity", name: "会员积分" },
  { field: "documentPurchased", name: "扩容包积分" },
  { field: "documentTask", name: "任务积分" },
])

const PLAN_BY_VIP_LEVEL = Object.freeze({
  1: "免费版",
  2: "文档会员",
  3: "文档超级会员",
  4: "文档超级会员Plus",
  5: "不可用",
})

function numericOf(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  const text = String(value ?? "").trim().replace(/[\s,，_¥$€£]/g, "")
  const match = text.match(/^(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)([kKmM])?$/)
  if (!match) return null
  const base = Number(match[1])
  if (!Number.isFinite(base)) return null
  const suffix = match[2]?.toLowerCase()
  if (suffix === "k") return base * 1024
  if (suffix === "m") return base * 1024 * 1024
  return base
}

export function creditTextOf(value) {
  const text = String(value ?? "").trim()
  if (!text) return ""
  return text.endsWith("积分") ? text.slice(0, -2).trim() : text
}

function balanceWindowOf(name, balanceText) {
  const text = creditTextOf(balanceText)
  if (!text) return null
  const balance = numericOf(text)
  if (balance === null || balance <= 0) return null
  return { name, balance, balanceText: text, unit: UNIT }
}

function barWindowOf(name, remainingText, grantText) {
  const limit = numericOf(creditTextOf(grantText))
  const remaining = numericOf(creditTextOf(remainingText))
  if (limit === null || limit <= 0 || remaining === null) return null
  const amount = Math.max(0, limit - remaining)
  const used = Math.round((amount / limit) * 10000) / 100
  const window = { name, amount, limit, used, unit: UNIT }
  if (used > 0) window.marker = used
  return window
}

function poolWindowOf(name, pool) {
  return barWindowOf(name, pool?.remainingDisplay, pool?.cycleGrantDisplay) ?? balanceWindowOf(name, pool?.remainingDisplay)
}

function buddyOneWindowsOf(groups) {
  const windows = []
  for (const group of Array.isArray(groups) ? groups : []) {
    const window = balanceWindowOf(String(group?.name ?? "").trim() || "Buddy One 积分", group?.cycleRemainCapacity)
    if (window) windows.push(window)
  }
  return windows
}

export function quotaWindowsOf(payload) {
  const result = payload?.result
  if (!result || typeof result !== "object") throw new Error("额度接口没有 result（本地策略）")
  const windows = []
  for (const pool of POOL_WINDOWS) {
    const window = poolWindowOf(pool.name, result[pool.field])
    if (window) windows.push(window)
  }
  windows.push(...buddyOneWindowsOf(result?.buddyOneResourceSummary?.creditGroups))
  return windows
}

export function balanceTextOf(payload) {
  const result = payload?.result ?? {}
  if (result.combinedBalanceAvailable === true) {
    const combined = creditTextOf(result.combinedRemainingDisplay) || creditTextOf(result.combinedRemaining)
    if (combined) return combined
  }
  return creditTextOf(result.documentRemainingDisplay)
}

export function planOf(vipLevel) {
  const level = Number(vipLevel)
  return PLAN_BY_VIP_LEVEL[level] ?? ""
}

export function vipLevelOfUserInfo(payload) {
  const vip = payload?.vip
  if (typeof vip === "string") {
    try {
      return JSON.parse(vip)?.vip_level ?? null
    } catch {
      return null
    }
  }
  if (vip && typeof vip === "object") return vip.vip_level ?? null
  return null
}

export function planFromUserInfoAndVipCenter(userInfoPayload, vipCenterPayload) {
  const userPlan = planOf(vipLevelOfUserInfo(userInfoPayload))
  if (userPlan) return userPlan
  return planOf(vipCenterPayload?.result?.all?.info?.vip_level)
}
