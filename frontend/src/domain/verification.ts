import type { EntryRow } from '@/data/types'

// 层段核验单：按深度范围核实进尺分段，连续长度结论驱动钻孔阶段收孔。
export const MODULE = 'layer_check'
export const ENTITY = '层段核验单'
export const NAME = '层段核验'
export const OPERATION_TERM = '层段核验'

export const NO_FIELD = '核验单号'
export const BORE_FIELD = '钻孔编号'
export const FROM_FIELD = '起始深度m'
export const TO_FIELD = '终止深度m'

export const FIELDS = [NO_FIELD, BORE_FIELD, FROM_FIELD, TO_FIELD, '核验人', '核验日期', '附注']
export const REQUIRED_FIELDS = [NO_FIELD, BORE_FIELD, FROM_FIELD, TO_FIELD]
export const STATUS_ORDER = ['草稿', '待核实', '已核实', '挂起复核', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  层段核验: '已核实',
  提交核实: '待核实',
  撤回记录: '已撤回',
}

// 尚未形成核实结论、仍可能与已核实段冲突的状态。
export const PENDING_STATUSES = ['草稿', '待核实', '挂起复核']
export const VERIFIED_STATUS = '已核实'

export type DepthInterval = { from: number; to: number }

export type SegmentRef = {
  id: number
  核验单号: string
  from: number
  to: number
  length: number
}

export type PendingSegment = SegmentRef & { status: string }

export type ConflictDetail = {
  a: SegmentRef
  b: SegmentRef
  from: number
  to: number
  length: number
}

export type PendingConflict = {
  sheet: PendingSegment
  against: SegmentRef
  from: number
  to: number
  length: number
}

export type ContinuousBlock = DepthInterval & {
  length: number
  segments: SegmentRef[]
}

export type VerificationResult = {
  borehole: string
  verified: SegmentRef[]
  pending: PendingSegment[]
  // 已核实层段两两之间的实质交叠（相邻端点不算交叠）。
  verifiedConflicts: ConflictDetail[]
  // 未核实编录与已核实层段的交叠：收孔时必须挂起复核。
  pendingConflicts: PendingConflict[]
  // 已核实层段按并集合并后的连续段；相邻端点相接即合并，端点不重复计。
  continuous: ContinuousBlock[]
}

export type CloseEvaluation = {
  outcome: 'closed' | 'hold'
  reason: 'conflict' | 'insufficient' | 'none'
  requestLength: number
  continuousLength: number
  headFrom: number | null
  headTo: number | null
  // 当次收孔实际凭以通过的已核实段（按深度排序）。
  segments: SegmentRef[]
  verifiedConflicts: ConflictDetail[]
  pendingConflicts: PendingConflict[]
  // 申请进尺范围内、已核实连续段覆盖不到的缺口。
  gaps: DepthInterval[]
  union: DepthInterval[]
}

export function roundMeter(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function formatRange(from: number, to: number): string {
  return `${roundMeter(from)}—${roundMeter(to)}m`
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

// 深度区间必须是合法数字：起点不小于 0，终点严格大于起点。
export function parseDepthRange(values: Record<string, unknown>): {
  ok: boolean
  errors: string[]
  interval?: DepthInterval
} {
  const errors: string[] = []
  const rawFrom = values[FROM_FIELD]
  const rawTo = values[TO_FIELD]
  const from = Number(rawFrom)
  const to = Number(rawTo)
  if (rawFrom === undefined || rawFrom === null || String(rawFrom).trim() === '' || Number.isNaN(from)) {
    errors.push(`${FROM_FIELD}须填写数字`)
  } else if (from < 0) {
    errors.push(`${FROM_FIELD}不能为负数`)
  }
  if (rawTo === undefined || rawTo === null || String(rawTo).trim() === '' || Number.isNaN(to)) {
    errors.push(`${TO_FIELD}须填写数字`)
  } else if (!Number.isNaN(from) && to <= from) {
    errors.push(`${TO_FIELD}必须大于${FROM_FIELD}`)
  }
  if (errors.length) {
    return { ok: false, errors }
  }
  return { ok: true, errors: [], interval: { from, to } }
}

export function rowInterval(row: EntryRow): DepthInterval | null {
  const parsed = parseDepthRange({
    [FROM_FIELD]: row[FROM_FIELD],
    [TO_FIELD]: row[TO_FIELD],
  })
  return parsed.ok && parsed.interval ? parsed.interval : null
}

function toSegment(row: EntryRow, interval: DepthInterval, status?: string): SegmentRef | PendingSegment {
  const base: SegmentRef = {
    id: Number(row.id),
    核验单号: String(row[NO_FIELD] ?? ''),
    from: interval.from,
    to: interval.to,
    length: roundMeter(interval.to - interval.from),
  }
  return status ? { ...base, status } : base
}

function overlapOf(a: DepthInterval, b: DepthInterval): DepthInterval | null {
  const from = Math.max(a.from, b.from)
  const to = Math.min(a.to, b.to)
  // 端点相接（from === to）不是实质交叠，交叉米数为 0。
  if (from < to) {
    return { from, to }
  }
  return null
}

// 区间并集：相接或交叠都合并为一段，长度按并集算，天然不双算。
export function mergeIntervals(intervals: DepthInterval[]): DepthInterval[] {
  const sorted = intervals
    .map((item) => ({ from: item.from, to: item.to }))
    .sort((a, b) => a.from - b.from || a.to - b.to)
  const merged: DepthInterval[] = []
  for (const item of sorted) {
    const last = merged[merged.length - 1]
    if (last && item.from <= last.to) {
      last.to = Math.max(last.to, item.to)
    } else {
      merged.push({ ...item })
    }
  }
  return merged
}

export function computeVerification(borehole: string, rows: EntryRow[]): VerificationResult {
  const sameBorehole = rows.filter((row) => String(row[BORE_FIELD] ?? '') === borehole)
  const verified: SegmentRef[] = []
  const pending: PendingSegment[] = []
  for (const row of sameBorehole) {
    const interval = rowInterval(row)
    if (!interval) {
      continue
    }
    if (row.status === VERIFIED_STATUS) {
      verified.push(toSegment(row, interval) as SegmentRef)
    } else if (PENDING_STATUSES.includes(String(row.status))) {
      pending.push(toSegment(row, interval, String(row.status)) as PendingSegment)
    }
  }
  verified.sort((a, b) => a.from - b.from || a.to - b.to)

  const verifiedConflicts: ConflictDetail[] = []
  for (let i = 0; i < verified.length; i += 1) {
    for (let j = i + 1; j < verified.length; j += 1) {
      const hit = overlapOf(verified[i], verified[j])
      if (hit) {
        verifiedConflicts.push({
          a: verified[i],
          b: verified[j],
          from: hit.from,
          to: hit.to,
          length: roundMeter(hit.to - hit.from),
        })
      }
    }
  }

  // 未核实编录只有与已核实层段交叠时才构成复核事项；
  // 落在已核实范围之外的未核实编录不参与连续进尺，留待补核即可。
  const pendingConflicts: PendingConflict[] = []
  for (const sheet of pending) {
    for (const against of verified) {
      const hit = overlapOf(sheet, against)
      if (hit) {
        pendingConflicts.push({
          sheet,
          against,
          from: hit.from,
          to: hit.to,
          length: roundMeter(hit.to - hit.from),
        })
      }
    }
  }
  const union = mergeIntervals(verified.map((item) => ({ from: item.from, to: item.to })))
  const continuous: ContinuousBlock[] = union.map((block) => ({
    ...block,
    length: roundMeter(block.to - block.from),
    segments: verified.filter((item) => item.from < block.to && item.to > block.from),
  }))

  return { borehole, verified, pending, verifiedConflicts, pendingConflicts, continuous }
}

// 申请进尺 [0, requestLength] 内尚未被「自孔口连续段」覆盖的缺口。
// 缺口之后的孤立段不能补洞：连续进尺只认从 0 开始相接的那一段。
export function uncoveredGaps(requestLength: number, union: DepthInterval[]): DepthInterval[] {
  const gaps: DepthInterval[] = []
  if (!(requestLength > 0)) {
    return gaps
  }
  const head = mergeIntervals(union).find((block) => block.from === 0)
  const coveredTo = head ? Math.min(head.to, requestLength) : 0
  if (coveredTo < requestLength) {
    gaps.push({ from: roundMeter(coveredTo), to: roundMeter(requestLength) })
  }
  return gaps
}

// 收孔评估：只认同已核实层段；交叠挂起，缺口挂起，绝不把交叠米数双算。
export function evaluateCloseHole(
  borehole: string,
  requestLength: number,
  rows: EntryRow[],
): CloseEvaluation {
  const result = computeVerification(borehole, rows)
  const union = mergeIntervals(result.verified.map((item) => ({ from: item.from, to: item.to })))
  const head = result.continuous.find((block) => block.from === 0) ?? null
  const continuousLength = head ? head.length : 0

  const base = {
    requestLength,
    continuousLength,
    headFrom: head ? head.from : null,
    headTo: head ? head.to : null,
    verifiedConflicts: result.verifiedConflicts,
    pendingConflicts: result.pendingConflicts,
    union,
  }

  if (!(requestLength > 0)) {
    return { ...base, outcome: 'hold', reason: 'none', segments: [], gaps: [] }
  }

  const blocked = result.verifiedConflicts.length > 0 || result.pendingConflicts.length > 0
  const gaps = uncoveredGaps(requestLength, union)

  if (blocked) {
    return { ...base, outcome: 'hold', reason: 'conflict', segments: [], gaps }
  }
  if (!head || head.to + 1e-9 < requestLength) {
    return { ...base, outcome: 'hold', reason: 'insufficient', segments: [], gaps }
  }

  // 只取对 [0, requestLength] 有贡献的已核实段；回执保留各段原始深度范围。
  const segments = head.segments
    .filter((item) => item.from < requestLength && item.to > 0)
    .sort((a, b) => a.from - b.from)
  return { ...base, outcome: 'closed', reason: 'none', segments, gaps: [] }
}

export function domainSnapshot(rows: EntryRow[]) {
  const boreholes = new Set(rows.map((row) => String(row[BORE_FIELD] ?? ''))).size
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}核实台账`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    boreholes,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
