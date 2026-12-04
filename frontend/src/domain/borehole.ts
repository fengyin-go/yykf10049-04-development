import type { EntryRow } from '@/data/types'

export const MODULE = 'borehole'
export const ENTITY = '钻孔'
export const NAME = '钻孔记录'
export const OPERATION_TERM = "钻孔确认"
export const BORE_FIELD = '钻孔编号'
// 阶段收孔申请的进尺（米）：经办提交收孔时填写，例如 8。
export const REQUEST_FIELD = '申请进尺m'
export const FIELDS = ["钻孔编号", "开孔直径", "终孔深度", REQUEST_FIELD, "钻探日期", "负责人", "附注"]
export const REQUIRED_FIELDS = ["钻孔编号", "开孔直径", "终孔深度"]
// 已收孔为阶段终态；挂起复核期间现场暂停收孔，可回原申请补核后恢复。
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "挂起复核", "已收孔", "已撤回"]
export const ACTION_RULES: Record<string, string> = {
  "钻孔确认": "已确认",
  "提交确认": "待确认",
  "申请收孔": "挂起复核",
  "恢复收孔": "已收孔",
  "撤回记录": "已撤回",
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
