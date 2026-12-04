import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import {
  BORE_FIELD as LAYER_BORE_FIELD,
  computeVerification,
  evaluateCloseHole,
  formatRange,
  MODULE as LAYER_CHECK_MODULE,
  parseDepthRange,
  PENDING_STATUSES,
  roundMeter,
  VERIFIED_STATUS,
} from '@/domain/verification'
import type { CloseEvaluation } from '@/domain/verification'
import {
  BORE_FIELD as BOREHOLE_BOREFIELD,
  MODULE as BOREHOLE_MODULE,
  REQUEST_FIELD,
} from '@/domain/borehole'
import { listReceipts, nextReceiptId, resetReceipts, saveReceipt } from '@/domain/receipts'
import type { CloseReceipt } from '@/domain/receipts'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  if (key === LAYER_CHECK_MODULE) {
    const depth = parseDepthRange(values)
    if (!depth.ok) {
      return { ok: false, message: depth.errors.join('；') }
    }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

type SegmentRefLite = { id: number; 核验单号: string; from: number; to: number; length: number }

function conflictText(evaluation: CloseEvaluation): string {
  const lines: string[] = []
  for (const item of evaluation.pendingConflicts) {
    lines.push(
      `未核实编录${item.sheet.核验单号}（${formatRange(item.sheet.from, item.sheet.to)}）与已核实段${item.against.核验单号}交叠 ${formatRange(item.from, item.to)}，共 ${item.length}m`,
    )
  }
  for (const item of evaluation.verifiedConflicts) {
    lines.push(
      `已核实段${item.a.核验单号}与${item.b.核验单号}交叠 ${formatRange(item.from, item.to)}，共 ${item.length}m，库内只认同一次核实结果`,
    )
  }
  return lines.join('；')
}

// 层段核验单执行「层段核验」：同孔已核实层段之间、或与未核实补报交叠时挂起复核，不形成重复核实。
function runLayerVerification(rows: EntryRow[], index: number): ActionResult {
  const row = rows[index]
  if (row.status === VERIFIED_STATUS) {
    return { ok: false, message: `核验单${row['核验单号'] ?? ''}已是「${VERIFIED_STATUS}」，无需重复核实` }
  }
  const depth = parseDepthRange(row)
  if (!depth.ok) {
    return { ok: false, message: depth.errors.join('；') }
  }
  const interval = depth.interval!
  const borehole = String(row[LAYER_BORE_FIELD] ?? '')
  const others = rows.filter(
    (candidate) =>
      Number(candidate.id) !== Number(row.id) &&
      String(candidate[LAYER_BORE_FIELD] ?? '') === borehole,
  )

  const verifiedHit: SegmentRefLite[] = []
  const pendingHit: SegmentRefLite[] = []
  for (const candidate of others) {
    const candidateRange = parseDepthRange(candidate)
    if (!candidateRange.ok || !candidateRange.interval) {
      continue
    }
    const other = candidateRange.interval
    const from = Math.max(interval.from, other.from)
    const to = Math.min(interval.to, other.to)
    if (from < to) {
      const ref: SegmentRefLite = {
        id: Number(candidate.id),
        核验单号: String(candidate['核验单号'] ?? ''),
        from: other.from,
        to: other.to,
        length: roundMeter(other.to - other.from),
      }
      if (candidate.status === VERIFIED_STATUS) {
        verifiedHit.push(ref)
      } else if (PENDING_STATUSES.includes(String(candidate.status))) {
        pendingHit.push(ref)
      }
    }
  }

  const next = [...rows]
  if (verifiedHit.length || pendingHit.length) {
    next[index] = { ...row, status: '挂起复核', pending: true, abnormal: true }
    saveRows(LAYER_CHECK_MODULE, next)
    const parts: string[] = []
    if (verifiedHit.length) {
      parts.push(
        `与已核实段 ${verifiedHit.map((item) => `${item.核验单号}（${formatRange(item.from, item.to)}）`).join('、')} 交叠，库内只认同一次核实结果`,
      )
    }
    if (pendingHit.length) {
      parts.push(
        `与未核实编录 ${pendingHit.map((item) => `${item.核验单号}（${formatRange(item.from, item.to)}）`).join('、')} 交叠，须先复核冲突米数`,
      )
    }
    return {
      ok: false,
      message: `核验单${row['核验单号'] ?? ''}挂起复核：${parts.join('；')}。现场暂停相关收孔，可回原申请补核`,
      details: { verifiedHit, pendingHit },
    }
  }

  next[index] = { ...row, status: VERIFIED_STATUS, pending: false, abnormal: false }
  saveRows(LAYER_CHECK_MODULE, next)
  const summary = computeVerification(borehole, next)
  const head = summary.continuous.find((block) => block.from === 0)
  const tail = head ? `，自孔口连续进尺 ${head.length}m（${formatRange(head.from, head.to)}）` : ''
  return { ok: true, message: `核验单${row['核验单号'] ?? ''}已核实${tail}` }
}

function requestLengthOf(row: EntryRow): number {
  return Number(row[REQUEST_FIELD])
}

function buildReceipt(row: EntryRow, evaluation: CloseEvaluation): CloseReceipt {
  const id = nextReceiptId()
  return {
    id,
    receiptNo: `SK-${String(id).padStart(4, '0')}`,
    borehole: String(row[BOREHOLE_BOREFIELD] ?? ''),
    requestLength: evaluation.requestLength,
    acceptedLength: roundMeter(evaluation.requestLength),
    range: formatRange(0, evaluation.requestLength),
    segments: evaluation.segments.map((segment) => ({
      核验单号: segment.核验单号,
      from: roundMeter(segment.from),
      to: roundMeter(segment.to),
      length: segment.length,
      range: formatRange(segment.from, segment.to),
    })),
    operator: String(row['负责人'] ?? ''),
    createdAt: new Date().toISOString(),
    applicationId: Number(row.id),
  }
}

function holdMessage(evaluation: CloseEvaluation): string {
  if (evaluation.reason === 'conflict') {
    return `收孔申请挂起复核：发现与核实段冲突的编录（${conflictText(evaluation)}），现场暂停收孔；冲突处理后可回原申请执行「恢复收孔」`
  }
  const gapText = evaluation.gaps
    .map((gap) => formatRange(gap.from, gap.to))
    .join('、')
  return `收孔申请挂起复核：申请 ${roundMeter(evaluation.requestLength)}m，已核实自孔口连续进尺仅 ${evaluation.continuousLength}m，缺口 ${gapText}；缺段编录可保留待补，不能作为连续进尺通过收孔`
}

// 钻孔「申请收孔」：只用已核实层段算连续进尺；成功出具回执快照，失败挂起复核并暂停现场收孔。
function runCloseHole(rows: EntryRow[], index: number): ActionResult {
  const row = rows[index]
  if (row.status === '已收孔') {
    return { ok: false, message: '该钻孔已完成阶段收孔，不能重复申请；新阶段收孔请另立钻孔申请' }
  }
  if (row.status === '挂起复核') {
    return {
      ok: false,
      message: '该申请已挂起复核、现场暂停收孔；请回原申请处理冲突或补齐层段后执行「恢复收孔」，不要重复提交',
    }
  }
  const requestLength = requestLengthOf(row)
  if (!(requestLength > 0)) {
    return { ok: false, message: `请先在「${REQUEST_FIELD}」填写大于 0 的申请进尺（米）` }
  }
  const evaluation = evaluateCloseHole(
    String(row[BOREHOLE_BOREFIELD] ?? ''),
    requestLength,
    listRows(LAYER_CHECK_MODULE),
  )
  const next = [...rows]
  if (evaluation.outcome === 'hold') {
    next[index] = { ...row, status: '挂起复核', pending: true, abnormal: true }
    saveRows(BOREHOLE_MODULE, next)
    return { ok: false, message: holdMessage(evaluation), details: evaluation }
  }
  const receipt = buildReceipt(row, evaluation)
  saveReceipt(receipt)
  next[index] = { ...row, status: '已收孔', pending: false, abnormal: false }
  saveRows(BOREHOLE_MODULE, next)
  const segmentText = evaluation.segments
    .map((segment) => `${segment.核验单号}（${formatRange(segment.from, segment.to)}，${segment.length}m）`)
    .join('、')
  return {
    ok: true,
    message: `钻孔${row[BOREHOLE_BOREFIELD]}已按 ${receipt.range} 阶段收孔，回执 ${receipt.receiptNo} 凭 ${evaluation.segments.length} 段已核实层段：${segmentText}；交叠米数未双算`,
    receipt,
  }
}

// 钻孔「恢复收孔」：必须回原挂起申请，重新按当前已核实层段评估；通过才出回执。
function runResumeClose(rows: EntryRow[], index: number): ActionResult {
  const row = rows[index]
  if (row.status !== '挂起复核') {
    return { ok: false, message: '只有「挂起复核」的原收孔申请才能恢复收孔' }
  }
  const requestLength = requestLengthOf(row)
  if (!(requestLength > 0)) {
    return { ok: false, message: `原申请缺少有效的「${REQUEST_FIELD}」` }
  }
  const evaluation = evaluateCloseHole(
    String(row[BOREHOLE_BOREFIELD] ?? ''),
    requestLength,
    listRows(LAYER_CHECK_MODULE),
  )
  if (evaluation.outcome === 'hold') {
    return { ok: false, message: holdMessage(evaluation), details: evaluation }
  }
  const next = [...rows]
  const receipt = buildReceipt(row, evaluation)
  saveReceipt(receipt)
  next[index] = { ...row, status: '已收孔', pending: false, abnormal: false }
  saveRows(BOREHOLE_MODULE, next)
  const segmentText = evaluation.segments
    .map((segment) => `${segment.核验单号}（${formatRange(segment.from, segment.to)}，${segment.length}m）`)
    .join('、')
  return {
    ok: true,
    message: `原收孔申请复核通过，钻孔${row[BOREHOLE_BOREFIELD]}按 ${receipt.range} 收孔，回执 ${receipt.receiptNo} 凭 ${evaluation.segments.length} 段已核实层段：${segmentText}`,
    receipt,
  }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }

  // 层段核验单：核实动作附带交叠挂起规则。
  if (key === LAYER_CHECK_MODULE && action === '层段核验') {
    return runLayerVerification(rows, index)
  }
  // 钻孔收孔：连续进尺结论只来自已核实层段，回执按当次快照留存。
  if (key === BOREHOLE_MODULE && action === '申请收孔') {
    return runCloseHole(rows, index)
  }
  if (key === BOREHOLE_MODULE && action === '恢复收孔') {
    return runResumeClose(rows, index)
  }

  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认' && target !== '已核实' && target !== '已收孔',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  if (key === BOREHOLE_MODULE || key === LAYER_CHECK_MODULE) {
    resetReceipts()
  }
  return listEntries(key)
}

// 层段核验页的按孔汇总：连续段、冲突与连续长度结论一屏可见。
export function layerVerificationSummary(borehole?: string) {
  const rows = listRows(LAYER_CHECK_MODULE)
  const boreholes = [...new Set(rows.map((row) => String(row[LAYER_BORE_FIELD] ?? '')))]
  const targets = borehole ? [borehole] : boreholes
  return targets
    .filter((name) => name !== '')
    .map((name) => {
      const result = computeVerification(name, rows)
      const head = result.continuous.find((block) => block.from === 0) ?? null
      return {
        borehole: name,
        verifiedCount: result.verified.length,
        pendingCount: result.pending.length,
        headContinuousLength: head ? head.length : 0,
        headRange: head ? formatRange(head.from, head.to) : '—',
        continuous: result.continuous.map((block) => ({
          range: formatRange(block.from, block.to),
          length: block.length,
          sheets: block.segments.map((segment) => segment.核验单号),
        })),
        verifiedConflicts: result.verifiedConflicts.map((item) => ({
          range: formatRange(item.from, item.to),
          length: item.length,
          a: item.a.核验单号,
          b: item.b.核验单号,
        })),
        pendingConflicts: result.pendingConflicts.map((item) => ({
          range: formatRange(item.from, item.to),
          length: item.length,
          sheet: item.sheet.核验单号,
          against: item.against.核验单号,
        })),
      }
    })
}

// 钻孔页的收孔待办：当前申请能否收、挂起原因、历史回执回查。
export function boreholeCloseInfo(borehole: string, requestLength: number) {
  const evaluation = evaluateCloseHole(borehole, requestLength, listRows(LAYER_CHECK_MODULE))
  return {
    borehole,
    outcome: evaluation.outcome,
    reason: evaluation.reason,
    requestLength: roundMeter(evaluation.requestLength),
    continuousLength: evaluation.continuousLength,
    headRange:
      evaluation.headFrom === null || evaluation.headTo === null
        ? '—'
        : formatRange(evaluation.headFrom, evaluation.headTo),
    gaps: evaluation.gaps.map((gap) => ({ range: formatRange(gap.from, gap.to) })),
    pendingConflicts: evaluation.pendingConflicts.map((item) => ({
      sheet: item.sheet.核验单号,
      sheetRange: formatRange(item.sheet.from, item.sheet.to),
      against: item.against.核验单号,
      range: formatRange(item.from, item.to),
      length: item.length,
    })),
    verifiedConflicts: evaluation.verifiedConflicts.map((item) => ({
      a: item.a.核验单号,
      b: item.b.核验单号,
      range: formatRange(item.from, item.to),
      length: item.length,
    })),
    receipts: listReceipts(borehole).map((receipt) => ({
      receiptNo: receipt.receiptNo,
      range: receipt.range,
      acceptedLength: receipt.acceptedLength,
      createdAt: receipt.createdAt,
      segments: receipt.segments.map((segment) => ({
        sheet: segment.核验单号,
        range: formatRange(segment.from, segment.to),
        length: segment.length,
      })),
    })),
  }
}

export function listCloseReceipts(borehole?: string) {
  return listReceipts(borehole)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `﻿${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
