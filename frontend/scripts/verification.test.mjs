// 层段核验纯领域规则测试：区间合并、连续段、交叠不双算、收孔评估。
// 运行：npm test（test-bundle.mjs 先把 TS 源码打包到 scripts/bundled/）
import test from 'node:test'
import assert from 'node:assert/strict'

import './test-bundle.mjs'
const {
  computeVerification,
  evaluateCloseHole,
  formatRange,
  mergeIntervals,
  parseDepthRange,
  uncoveredGaps,
} = await import('./bundled/verification.mjs')

function sheet(id, no, from, to, status, borehole = 'K1') {
  return {
    id,
    status,
    pending: status !== '已核实' && status !== '已撤回',
    abnormal: status === '挂起复核',
    核验单号: no,
    钻孔编号: borehole,
    起始深度m: String(from),
    终止深度m: String(to),
  }
}

test('深度区间解析：负数起点、倒置区间、非数字一律拒绝', () => {
  assert.equal(parseDepthRange({ 起始深度m: '0', 终止深度m: '4' }).ok, true)
  assert.equal(parseDepthRange({ 起始深度m: '-1', 终止深度m: '4' }).ok, false)
  assert.equal(parseDepthRange({ 起始深度m: '4', 终止深度m: '4' }).ok, false)
  assert.equal(parseDepthRange({ 起始深度m: '8', 终止深度m: '4' }).ok, false)
  assert.equal(parseDepthRange({ 起始深度m: 'abc', 终止深度m: '4' }).ok, false)
})

test('区间并集：相邻端点相接即合并，端点不重复计入；交叠按并集不双算', () => {
  // 0—4 与 4—8 相邻，合并为 0—8，长度 8 而不是 4+4 之外另算
  const adjacent = mergeIntervals([
    { from: 0, to: 4 },
    { from: 4, to: 8 },
  ])
  assert.deepEqual(adjacent, [{ from: 0, to: 8 }])
  assert.equal(adjacent[0].to - adjacent[0].from, 8)

  // 0—6 与 4—8 交叠，合并后仍为 0—8，交叉的 4—6 只算一次
  const overlapping = mergeIntervals([
    { from: 0, to: 6 },
    { from: 4, to: 8 },
  ])
  assert.deepEqual(overlapping, [{ from: 0, to: 8 }])

  // 中间有缺口时拆成两段，缺段不能拼成连续
  const gapped = mergeIntervals([
    { from: 0, to: 4 },
    { from: 5, to: 8 },
  ])
  assert.deepEqual(gapped, [
    { from: 0, to: 4 },
    { from: 5, to: 8 },
  ])
})

test('已核实 0—4、4—8：连续进尺为 8m，回执候选段保留各自原始范围', () => {
  const rows = [
    sheet(1, 'S-01', 0, 4, '已核实'),
    sheet(2, 'S-02', 4, 8, '已核实'),
  ]
  const result = computeVerification('K1', rows)
  assert.equal(result.continuous.length, 1)
  assert.equal(result.continuous[0].length, 8)
  assert.deepEqual(result.continuous[0].segments.map((s) => s.核验单号), ['S-01', 'S-02'])

  const evaluation = evaluateCloseHole('K1', 8, rows)
  assert.equal(evaluation.outcome, 'closed')
  assert.equal(evaluation.continuousLength, 8)
  assert.deepEqual(
    evaluation.segments.map((s) => [s.核验单号, formatRange(s.from, s.to)]),
    [
      ['S-01', '0—4m'],
      ['S-02', '4—8m'],
    ],
  )
})

test('交叠的两份已核实地层只认同一次核实结果，并标出冲突米数', () => {
  const rows = [
    sheet(1, 'S-01', 0, 6, '已核实'),
    sheet(2, 'S-02', 4, 8, '已核实'),
  ]
  const result = computeVerification('K1', rows)
  assert.equal(result.verifiedConflicts.length, 1)
  assert.deepEqual(
    [result.verifiedConflicts[0].from, result.verifiedConflicts[0].to],
    [4, 6],
  )
  assert.equal(result.verifiedConflicts[0].length, 2)
  // 并集连续长度仍按 0—8 = 8m，交叉的 2m 没有双算
  assert.equal(result.continuous[0].length, 8)

  const evaluation = evaluateCloseHole('K1', 8, rows)
  assert.equal(evaluation.outcome, 'hold')
  assert.equal(evaluation.reason, 'conflict')
})

test('迟到未核实编录 7—10 与已核实段交叠：8m 收孔必须挂起，绝不拼成 10m', () => {
  const rows = [
    sheet(1, 'S-01', 0, 4, '已核实'),
    sheet(2, 'S-02', 4, 8, '已核实'),
    sheet(3, 'S-03', 7, 10, '待核实'),
  ]
  const result = computeVerification('K1', rows)
  assert.equal(result.pendingConflicts.length, 1)
  assert.equal(result.pendingConflicts[0].sheet.核验单号, 'S-03')
  assert.deepEqual([result.pendingConflicts[0].from, result.pendingConflicts[0].to], [7, 8])

  const evaluation = evaluateCloseHole('K1', 8, rows)
  assert.equal(evaluation.outcome, 'hold')
  assert.equal(evaluation.reason, 'conflict')
  // 已核实连续长度仍只算 8m，不会因为 7—10 编录变成 10m
  assert.equal(evaluation.continuousLength, 8)
})

test('缺一段的编录可保留待补，但不能作为连续进尺通过收孔', () => {
  // 0—4 已核实，4—5 依据缺失，5—8 已核实：其它层段仍在库，但 8m 收孔不通过
  const rows = [
    sheet(1, 'S-01', 0, 4, '已核实'),
    sheet(2, 'S-02', 5, 8, '已核实'),
    sheet(3, 'S-03', 4, 5, '待核实'),
  ]
  const evaluation = evaluateCloseHole('K1', 8, rows)
  assert.equal(evaluation.outcome, 'hold')
  assert.equal(evaluation.reason, 'insufficient')
  assert.equal(evaluation.continuousLength, 4)
  assert.deepEqual(evaluation.gaps, [{ from: 4, to: 8 }])
})

test('缺口计算只统计自孔口连续段未覆盖的部分，缺口之后的段不能补洞', () => {
  const union = mergeIntervals([
    { from: 0, to: 4 },
    { from: 5, to: 8 },
  ])
  // 头部连续段只到 4m，4m 之后整段都是缺口（5—8 的孤立段不补洞）
  assert.deepEqual(uncoveredGaps(8, union), [{ from: 4, to: 8 }])
  // 申请只到 4m 时无缺口
  assert.deepEqual(uncoveredGaps(4, union), [])
  // 申请到 10m，缺口为 4—10
  assert.deepEqual(uncoveredGaps(10, union), [{ from: 4, to: 10 }])
})

test('从非孔口开始的核实段不能充当阶段收孔的连续进尺', () => {
  const rows = [sheet(1, 'S-01', 2, 10, '已核实')]
  const evaluation = evaluateCloseHole('K1', 8, rows)
  assert.equal(evaluation.outcome, 'hold')
  assert.equal(evaluation.reason, 'insufficient')
  assert.equal(evaluation.continuousLength, 0)
})

test('草稿与已撤回状态不参与连续进尺，也不触发交叠挂起', () => {
  const rows = [
    sheet(1, 'S-01', 0, 4, '已核实'),
    sheet(2, 'S-02', 4, 8, '草稿'),
    sheet(3, 'S-03', 2, 3, '已撤回'),
  ]
  const evaluation = evaluateCloseHole('K1', 8, rows)
  assert.equal(evaluation.outcome, 'hold')
  assert.equal(evaluation.reason, 'insufficient')
  assert.equal(evaluation.pendingConflicts.length, 0)
  assert.equal(evaluation.continuousLength, 4)
})

test('不同钻孔的层段互不串扰', () => {
  const rows = [
    sheet(1, 'S-01', 0, 4, '已核实', 'K1'),
    sheet(2, 'S-02', 0, 4, '已核实', 'K2'),
    sheet(3, 'S-03', 4, 8, '已核实', 'K2'),
  ]
  const k1 = computeVerification('K1', rows)
  const k2 = computeVerification('K2', rows)
  assert.equal(k1.verified.length, 1)
  assert.equal(k2.verified.length, 2)
  assert.equal(k1.continuous[0].length, 4)
  assert.equal(k2.continuous[0].length, 8)

  const evalK1 = evaluateCloseHole('K1', 8, rows)
  const evalK2 = evaluateCloseHole('K2', 8, rows)
  assert.equal(evalK1.continuousLength, 4)
  assert.equal(evalK2.continuousLength, 8)
  assert.equal(evalK1.outcome, 'hold')
  assert.equal(evalK2.outcome, 'closed')
})
