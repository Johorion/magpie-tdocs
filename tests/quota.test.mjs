import test from "node:test"
import assert from "node:assert/strict"
import {
  balanceTextOf,
  creditTextOf,
  planFromUserInfoAndVipCenter,
  planOf,
  quotaWindowsOf,
  vipLevelOfUserInfo,
} from "../src/quota.mjs"

function pool(remainingDisplay, cycleGrantDisplay = "") {
  return { remainingDisplay, cycleGrantDisplay, nextExpireTime: "0", nextExpireAmountDisplay: "0.00" }
}

test("只输出有余额的池：免费账号只有任务池 60.00", () => {
  const payload = {
    result: {
      documentRemainingDisplay: "60.00",
      documentIdentity: pool("0.00"),
      documentPurchased: pool("0.00"),
      documentTask: pool("60.00"),
      combinedRemainingDisplay: "",
      buddyOneResourceSummary: null,
    },
  }
  const windows = quotaWindowsOf(payload)
  assert.equal(windows.length, 1)
  assert.deepEqual(windows[0], { name: "任务积分", balance: 60, balanceText: "60.00", unit: "积分" })
  assert.equal(balanceTextOf(payload), "60.00")
})

test("有周期发放量时输出已用与总量，剩余为零也输出 100% 已用", () => {
  const payload = {
    result: {
      documentIdentity: pool("100.00", "500.00"),
      documentPurchased: pool("0.00", "200.00"),
      documentTask: pool("0.00"),
    },
  }
  const windows = quotaWindowsOf(payload)
  assert.deepEqual(windows, [
    { name: "会员积分", amount: 400, limit: 500, used: 80, unit: "积分", marker: 80 },
    { name: "扩容包积分", amount: 200, limit: 200, used: 100, unit: "积分", marker: 100 },
  ])
})

test("剩余超过发放量时已用取 0，不输出 marker", () => {
  const windows = quotaWindowsOf({ result: { documentIdentity: pool("600.00", "500.00") } })
  assert.deepEqual(windows, [{ name: "会员积分", amount: 0, limit: 500, used: 0, unit: "积分" }])
})

test("存在多个有余额的池与 Buddy One 多组时各出一个窗口", () => {
  const payload = {
    result: {
      documentIdentity: pool("10.00"),
      documentPurchased: pool("5.00"),
      documentTask: pool("60.00"),
      buddyOneResourceSummary: {
        creditGroups: [
          { kind: "a", name: "Buddy One 会员积分", cycleRemainCapacity: "12.50", capacityUnit: "credits" },
          { kind: "b", name: "Buddy One 扩容包", cycleRemainCapacity: 3, capacityUnit: "credits" },
          { kind: "c", name: "空组", cycleRemainCapacity: "0.00" },
        ],
      },
    },
  }
  const windows = quotaWindowsOf(payload)
  assert.deepEqual(windows.map((window) => window.name), ["会员积分", "扩容包积分", "任务积分", "Buddy One 会员积分", "Buddy One 扩容包"])
  assert.equal(windows[3].balanceText, "12.50")
  assert.equal(windows[3].balance, 12.5)
  assert.equal(windows[4].balance, 3)
  assert.ok(windows.every((window) => window.unit === "积分"))
})

test("余额为 0 或空字符串不输出窗口", () => {
  const payload = { result: { documentIdentity: pool("0.00"), documentPurchased: pool(""), documentTask: pool("") } }
  assert.deepEqual(quotaWindowsOf(payload), [])
})

test("带千分位与积分后缀的余额按数字归一", () => {
  const payload = { result: { documentTask: pool("1,234.00 积分") } }
  assert.deepEqual(quotaWindowsOf(payload), [{ name: "任务积分", balance: 1234, balanceText: "1,234.00", unit: "积分" }])
})

test("余额无法归一不输出窗口", () => {
  assert.deepEqual(quotaWindowsOf({ result: { documentTask: pool("无可用") } }), [])
})

test("缺 result 时报错", () => {
  assert.throws(() => quotaWindowsOf({}), /没有 result/)
  assert.throws(() => quotaWindowsOf(null), /没有 result/)
})

test("合并口径可用时才用合并余额", () => {
  const combined = { combinedBalanceAvailable: true, combinedRemainingDisplay: "88.00", documentRemainingDisplay: "60.00" }
  assert.equal(balanceTextOf({ result: combined }), "88.00")
  const combinedOff = { combinedBalanceAvailable: false, combinedRemainingDisplay: "88.00", documentRemainingDisplay: "60.00" }
  assert.equal(balanceTextOf({ result: combinedOff }), "60.00")
  const combinedEmpty = { combinedBalanceAvailable: true, combinedRemainingDisplay: "", combinedRemaining: 77, documentRemainingDisplay: "60.00" }
  assert.equal(balanceTextOf({ result: combinedEmpty }), "77")
  assert.equal(balanceTextOf({ result: { documentRemainingDisplay: "60.00" } }), "60.00")
})

test("余额文本去掉积分后缀", () => {
  assert.equal(creditTextOf("60.00 积分"), "60.00")
  assert.equal(creditTextOf("60.00"), "60.00")
  assert.equal(creditTextOf(undefined), "")
})

test("vip_level 映射官方套餐名", () => {
  assert.equal(planOf(1), "免费版")
  assert.equal(planOf(2), "文档会员")
  assert.equal(planOf(3), "文档超级会员")
  assert.equal(planOf(4), "文档超级会员Plus")
  assert.equal(planOf(5), "不可用")
  assert.equal(planOf(0), "")
  assert.equal(planOf("x"), "")
})

test("套餐等级优先 user_info 的 vip.vip_level，其次 info/all，忽略 vip_info", () => {
  const userInfo = { vip: JSON.stringify({ vip_level: 1 }), vip_info: { vip_level: 0 } }
  const vipCenter = { result: { all: { info: { vip_level: 3 } } } }
  assert.equal(vipLevelOfUserInfo(userInfo), 1)
  assert.equal(planFromUserInfoAndVipCenter(userInfo, vipCenter), "免费版")
  assert.equal(planFromUserInfoAndVipCenter({ vip_info: { vip_level: 4 } }, vipCenter), "文档超级会员")
  assert.equal(planFromUserInfoAndVipCenter({ vip: JSON.stringify({ vip_level: 0 }) }, vipCenter), "文档超级会员")
  assert.equal(planFromUserInfoAndVipCenter(null, vipCenter), "文档超级会员")
  assert.equal(planFromUserInfoAndVipCenter(null, null), "")
})
