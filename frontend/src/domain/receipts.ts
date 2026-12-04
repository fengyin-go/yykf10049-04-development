// 收孔回执单独落盘：回执是当次收孔的快照，之后新增或撤回层段都不改写历史回执。
const RECEIPT_STORAGE_KEY = 'field-sampler:close-receipts'

export type ReceiptSegment = {
  核验单号: string
  from: number
  to: number
  length: number
  range: string
}

export type CloseReceipt = {
  id: number
  receiptNo: string
  borehole: string
  requestLength: number
  acceptedLength: number
  range: string
  segments: ReceiptSegment[]
  operator: string
  createdAt: string
  applicationId: number
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readReceipts(): CloseReceipt[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return []
  }
  const raw = window.localStorage.getItem(RECEIPT_STORAGE_KEY)
  if (!raw) {
    return []
  }
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as CloseReceipt[]) : []
  } catch {
    return []
  }
}

function writeReceipts(receipts: CloseReceipt[]): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(RECEIPT_STORAGE_KEY, JSON.stringify(receipts))
  }
}

export function listReceipts(borehole?: string): CloseReceipt[] {
  const receipts = readReceipts()
  const matched = borehole
    ? receipts.filter((receipt) => receipt.borehole === borehole)
    : receipts
  return clone(matched).sort((a, b) => a.id - b.id)
}

export function saveReceipt(receipt: CloseReceipt): CloseReceipt {
  const receipts = readReceipts()
  receipts.push(clone(receipt))
  writeReceipts(receipts)
  return clone(receipt)
}

export function nextReceiptId(): number {
  return Math.max(0, ...readReceipts().map((receipt) => Number(receipt.id) || 0)) + 1
}

export function resetReceipts(): void {
  writeReceipts([])
}
