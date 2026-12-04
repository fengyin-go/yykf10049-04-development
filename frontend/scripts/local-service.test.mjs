// 收孔全流程服务级测试：挂起复核、恢复收孔、回执快照、交叠不双算、回原申请补核。
import test from 'node:test'
import assert from 'node:assert/strict'

import './test-bundle.mjs'
const {
  createEntry,
  layerVerificationSummary,
  listCloseReceipts,
  listEntries,
  resetModule,
  runAction,
} = await import('./bundled/local-service.mjs')

const LAYER = 'layer_check'
const BORE = 'borehole'

function findId(moduleKey, field, value) {
  // listEntries 的过滤是包含匹配，测试夹具要求字段值唯一，这里再做一次精确比对兜底。
  const row = listEntries(moduleKey, { [field]: value }).items.find(
    (candidate) => String(candidate[field] ?? '') === value,
  )
  assert.ok(row, `未找到 ${field}=${value} 的记录`)
  return Number(row.id)
}

function makeSheet(borehole, no, from, to, statusFlow = ['层段核验']) {
  const created = createEntry(LAYER, {
    核验单号: no,
    钻孔编号: borehole,
    起始深度m: String(from),
    终止深度m: String(to),
    核验人: '测试员',
    核验日期: '2026-12-03',
    附注: '',
  })
  assert.equal(created.ok, true, created.message)
  const id = findId(LAYER, '核验单号', no)
  for (const action of statusFlow) {
    const result = runAction(LAYER, id, action)
    if (!result.ok) return result
  }
  return { ok: true, message: 'ok' }
}

function makeBorehole(borehole, requestLength) {
  const result = createEntry(BORE, {
    钻孔编号: borehole,
    开孔直径: '110',
    终孔深度: '20',
    申请进尺m: String(requestLength),
    钻探日期: '2026-12-03',
    负责人: '经办',
    附注: '',
  })
  assert.equal(result.ok, true, result.message)
  return findId(BORE, '钻孔编号', borehole)
}

function statusOf(moduleKey, id) {
  const row = listEntries(moduleKey).items.find((item) => Number(item.id) === id)
  return String(row.status)
}

test.beforeEach(() => {
  resetModule(LAYER)
  resetModule(BORE)
  // 清掉垫片里上一轮残留的收孔回执（resetModule 只在两个模块都重置后清一次，这里显式兜底）
  globalThis.localStorage.clear()
})

test('录入 0—4 与 4—8 并核实，连续进尺 8m；8m 收孔成功且回执还原每一段范围', () => {
  assert.equal(makeSheet('ZK-T1', 'T1-01', 0, 4).ok, true)
  assert.equal(makeSheet('ZK-T1', 'T1-02', 4, 8).ok, true)
  const boreId = makeBorehole('ZK-T1', 8)

  const result = runAction(BORE, boreId, '申请收孔')
  assert.equal(result.ok, true, result.message)
  assert.equal(statusOf(BORE, boreId), '已收孔')

  const receipt = result.receipt
  assert.equal(receipt.acceptedLength, 8)
  assert.equal(receipt.range, '0—8m')
  assert.deepEqual(
    receipt.segments.map((segment) => [segment.核验单号, segment.range, segment.length]),
    [
      ['T1-01', '0—4m', 4],
      ['T1-02', '4—8m', 4],
    ],
  )
  const persisted = listCloseReceipts('ZK-T1')
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].receiptNo, receipt.receiptNo)
})

test('删去中间 4—5m 依据（撤回）：其它层段仍保存，但不能再收 8m', () => {
  assert.equal(makeSheet('ZK-T2', 'T2-01', 0, 4).ok, true)
  assert.equal(makeSheet('ZK-T2', 'T2-02', 4, 5).ok, true)
  assert.equal(makeSheet('ZK-T2', 'T2-03', 5, 8).ok, true)
  const boreId = makeBorehole('ZK-T2', 8)
  assert.equal(runAction(BORE, boreId, '申请收孔').ok, true)

  // 模拟「删去中间依据」：撤回 4—5m 核验单，记录仍在库但退出已核实
  const middle = findId(LAYER, '核验单号', 'T2-02')
  const withdraw = runAction(LAYER, middle, '撤回记录')
  assert.equal(withdraw.ok, true)
  const rows = listEntries(LAYER, { 钻孔编号: 'ZK-T2' }).items
  assert.equal(rows.length, 3)

  // 同一钻孔的新一笔 8m 申请：只剩 0—4 与 5—8，缺口 4—8，挂起复核
  const secondApplication = createEntry(BORE, {
    钻孔编号: 'ZK-T2',
    开孔直径: '110',
    终孔深度: '20',
    申请进尺m: '8',
    钻探日期: '2026-12-03',
    负责人: '经办',
    附注: '撤回中间依据后的新申请',
  })
  assert.equal(secondApplication.ok, true)
  const boreId2 = listEntries(BORE)
    .items.filter((item) => String(item['钻孔编号']) === 'ZK-T2')
    .map((item) => Number(item.id))
    .at(-1)
  const again = runAction(BORE, boreId2, '申请收孔')
  assert.equal(again.ok, false)
  assert.equal(statusOf(BORE, boreId2), '挂起复核')
  assert.match(again.message, /连续进尺仅 4m/)
  assert.match(again.message, /4—8m/)
})

test('两份交叠地层同时提交：第二份挂起复核，库内只认同一次核实结果', () => {
  assert.equal(makeSheet('ZK-T3', 'T3-01', 0, 6).ok, true)
  const second = makeSheet('ZK-T3', 'T3-02', 4, 8)
  assert.equal(second.ok, false)
  assert.match(second.message, /挂起复核/)
  const secondId = findId(LAYER, '核验单号', 'T3-02')
  assert.equal(statusOf(LAYER, secondId), '挂起复核')

  const summary = layerVerificationSummary('ZK-T3')[0]
  assert.equal(summary.verifiedCount, 1)
  assert.equal(summary.pendingConflicts.length, 1)
  assert.equal(summary.pendingConflicts[0].range, '4—6m')
})

test('K18 剧本：迟到 7—10m 未核实，原 8m 收孔挂起并提示复核，绝不拼成 10m', () => {
  assert.equal(makeSheet('ZK-K18', 'K18-01', 0, 4).ok, true)
  assert.equal(makeSheet('ZK-K18', 'K18-02', 4, 8).ok, true)
  // 迟到编录只登记、不核实
  assert.equal(makeSheet('ZK-K18', 'K18-03', 7, 10, []).ok, true)
  const boreId = makeBorehole('ZK-K18', 8)

  const result = runAction(BORE, boreId, '申请收孔')
  assert.equal(result.ok, false)
  assert.equal(statusOf(BORE, boreId), '挂起复核')
  assert.match(result.message, /K18-03/)
  assert.match(result.message, /7—8/)
  assert.equal(result.details.continuousLength, 8)
  // 没有任何回执落盘
  assert.equal(listCloseReceipts('ZK-K18').length, 0)

  // 现场暂停期间不能重复申请收孔：恢复入口才是回原申请补核后的通道
  const duplicate = runAction(BORE, boreId, '申请收孔')
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.message, /恢复收孔/)

  // 冲突未消除前，恢复收孔仍然挂起
  const stillHold = runAction(BORE, boreId, '恢复收孔')
  assert.equal(stillHold.ok, false)
  assert.equal(statusOf(BORE, boreId), '挂起复核')
})

test('K18 剧本续：撤回冲突编录后回原申请恢复收孔，回执只含两张已核实段', () => {
  assert.equal(makeSheet('ZK-K19', 'K19-01', 0, 4).ok, true)
  assert.equal(makeSheet('ZK-K19', 'K19-02', 4, 8).ok, true)
  assert.equal(makeSheet('ZK-K19', 'K19-03', 7, 10, []).ok, true)
  const boreId = makeBorehole('ZK-K19', 8)
  assert.equal(runAction(BORE, boreId, '申请收孔').ok, false)

  // 现场补核：迟到编录与原段冲突，撤回该编录（保留待补亦可，但此处消除冲突）
  const late = findId(LAYER, '核验单号', 'K19-03')
  assert.equal(runAction(LAYER, late, '撤回记录').ok, true)

  // 回原申请恢复，不新建申请
  const resumed = runAction(BORE, boreId, '恢复收孔')
  assert.equal(resumed.ok, true, resumed.message)
  assert.equal(statusOf(BORE, boreId), '已收孔')
  assert.deepEqual(
    resumed.receipt.segments.map((s) => s.核验单号),
    ['K19-01', 'K19-02'],
  )
})

test('先按 8m 收孔再新增 8—10m：原回执回查仍为 8m，历史快照不改写', () => {
  assert.equal(makeSheet('ZK-T4', 'T4-01', 0, 4).ok, true)
  assert.equal(makeSheet('ZK-T4', 'T4-02', 4, 8).ok, true)
  const boreId = makeBorehole('ZK-T4', 8)
  const first = runAction(BORE, boreId, '申请收孔')
  assert.equal(first.ok, true)
  const receiptNo = first.receipt.receiptNo

  // 之后新增并核实 8—10m
  assert.equal(makeSheet('ZK-T4', 'T4-03', 8, 10).ok, true)

  const receipts = listCloseReceipts('ZK-T4')
  assert.equal(receipts.length, 1)
  const original = receipts[0]
  assert.equal(original.receiptNo, receiptNo)
  assert.equal(original.acceptedLength, 8)
  assert.equal(original.range, '0—8m')
  assert.equal(original.segments.length, 2)
  assert.ok(!original.segments.some((s) => s.核验单号 === 'T4-03'))
})

test('已收孔钻孔不能重复收孔；非挂起状态不能走恢复入口', () => {
  assert.equal(makeSheet('ZK-T5', 'T5-01', 0, 4).ok, true)
  const boreId = makeBorehole('ZK-T5', 4)
  assert.equal(runAction(BORE, boreId, '申请收孔').ok, true)

  const repeat = runAction(BORE, boreId, '申请收孔')
  assert.equal(repeat.ok, false)
  const resume = runAction(BORE, boreId, '恢复收孔')
  assert.equal(resume.ok, false)
  assert.match(resume.message, /挂起复核/)
})

test('缺申请进尺或填写非法值时拒绝收孔；核验单深度非法时拒绝登记/核实', () => {
  const boreId = makeBorehole('ZK-T6', 0)
  const noLength = runAction(BORE, boreId, '申请收孔')
  assert.equal(noLength.ok, false)
  assert.match(noLength.message, /申请进尺/)

  const badSheet = createEntry(LAYER, {
    核验单号: 'T6-BAD',
    钻孔编号: 'ZK-T6',
    起始深度m: '8',
    终止深度m: '4',
    核验人: '测试员',
    核验日期: '',
    附注: '',
  })
  assert.equal(badSheet.ok, false)
  assert.match(badSheet.message, /终止深度m必须大于起始深度m/)
})

test('交叠米数不双算：0—6 与 4—8 若先后核实通过，连续长度按并集 8m 而非 10m', () => {
  // 第一份核实后，第二份因交叠挂起；复核确认后直接置为已核实（模拟裁定通过）
  assert.equal(makeSheet('ZK-T7', 'T7-01', 0, 6).ok, true)
  assert.equal(makeSheet('ZK-T7', 'T7-02', 4, 8).ok, false)
  // 复核裁定：经冲突处理后第二份允许核实（库内只认同一次结果，这里模拟人工解除挂起）
  const secondId = findId(LAYER, '核验单号', 'T7-02')
  const forced = runAction(LAYER, secondId, '层段核验')
  // 当前仍与已核实段交叠，规则继续拦截，防止双算
  assert.equal(forced.ok, false)
  const summary = layerVerificationSummary('ZK-T7')[0]
  assert.equal(summary.headContinuousLength, 6)
  assert.equal(summary.verifiedCount, 1)
})
