<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <!-- 层段核验：按孔汇总结论、连续段与冲突，连续长度结论驱动收孔待办 -->
    <section v-if="meta.key === 'layer_check'" class="rule-panel" data-testid="verification-panel">
      <h3>按钻孔汇总核验结论</h3>
      <p v-if="!verificationSummary.length" class="empty-state">暂无可汇总的核验单</p>
      <article v-for="item in verificationSummary" :key="item.borehole" class="rule-card" :data-testid="`verify-${item.borehole}`">
        <header class="rule-card-head">
          <strong>钻孔 {{ item.borehole }}</strong>
          <span>已核实 {{ item.verifiedCount }} 单 · 待核实 {{ item.pendingCount }} 单 · 自孔口连续进尺 {{ item.headContinuousLength }}m（{{ item.headRange }}）</span>
        </header>
        <p class="rule-line">连续段（相邻端点不重复计，交叠不双算）：</p>
        <ul class="rule-list">
          <li v-for="block in item.continuous" :key="block.range">
            {{ block.range }}，连续 {{ block.length }}m，凭 {{ block.sheets.join('、') }}
          </li>
        </ul>
        <div v-if="item.pendingConflicts.length" class="rule-warn" data-testid="pending-conflict">
          <p v-for="(conflict, i) in item.pendingConflicts" :key="`p-${i}`">
            待复核：编录 {{ conflict.sheet }} 与已核实段 {{ conflict.against }} 在 {{ conflict.range }} 交叠 {{ conflict.length }}m，相关收孔须挂起
          </p>
        </div>
        <div v-if="item.verifiedConflicts.length" class="rule-warn" data-testid="verified-conflict">
          <p v-for="(conflict, i) in item.verifiedConflicts" :key="`v-${i}`">
            已核实段冲突：{{ conflict.a }} 与 {{ conflict.b }} 在 {{ conflict.range }} 交叠 {{ conflict.length }}m，库内只认同一次核实结果
          </p>
        </div>
      </article>
    </section>

    <!-- 钻孔记录：收孔待办与回执回查，回执还原当次使用的每一段及深度范围 -->
    <section v-if="meta.key === 'borehole'" class="rule-panel" data-testid="closehole-panel">
      <h3>阶段收孔待办与回执回查</h3>
      <p v-if="!closeInfos.length" class="empty-state">暂无填写申请进尺的钻孔</p>
      <article v-for="info in closeInfos" :key="info.borehole" class="rule-card" :data-testid="`close-${info.borehole}`">
        <header class="rule-card-head">
          <strong>钻孔 {{ info.borehole }}</strong>
          <span>申请进尺 {{ info.requestLength }}m · 已核实自孔口连续 {{ info.continuousLength }}m（{{ info.headRange }}）</span>
        </header>
        <div v-if="info.pendingConflicts.length" class="rule-warn" data-testid="close-conflict">
          <p v-for="(conflict, i) in info.pendingConflicts" :key="`c-${i}`">
            停下复核：未核实编录 {{ conflict.sheet }}（{{ conflict.sheetRange }}）与已核实段 {{ conflict.against }} 交叠 {{ conflict.range }} 共 {{ conflict.length }}m，不能拼入收孔进尺
          </p>
        </div>
        <div v-if="info.verifiedConflicts.length" class="rule-warn">
          <p v-for="(conflict, i) in info.verifiedConflicts" :key="`vc-${i}`">
            核实冲突：{{ conflict.a }} 与 {{ conflict.b }} 交叠 {{ conflict.range }} 共 {{ conflict.length }}m
          </p>
        </div>
        <div v-if="info.gaps.length" class="rule-warn" data-testid="close-gap">
          <p v-for="(gap, i) in info.gaps" :key="`g-${i}`">连续进尺缺口：{{ gap.range }}，缺段编录保留待补，不能作为连续进尺通过收孔</p>
        </div>
        <p v-if="!info.pendingConflicts.length && !info.verifiedConflicts.length && !info.gaps.length" class="rule-ok">
          已核实层段实质连续，可按 {{ info.requestLength }}m 办理阶段收孔
        </p>
        <div v-if="info.receipts.length" class="receipt-list" data-testid="receipt-list">
          <p class="rule-line">收孔回执（历史快照，新增层段不改写）：</p>
          <div v-for="receipt in info.receipts" :key="receipt.receiptNo" class="receipt-card" :data-testid="`receipt-${receipt.receiptNo}`">
            <strong>{{ receipt.receiptNo }}</strong>
            <span>收孔范围 {{ receipt.range }} · 核定 {{ receipt.acceptedLength }}m · {{ receipt.createdAt.slice(0, 10) }}</span>
            <ul class="rule-list">
              <li v-for="(segment, i) in receipt.segments" :key="`${receipt.receiptNo}-${i}`">
                当次使用 {{ segment.sheet }}：深度范围 {{ segment.range }}，本段 {{ segment.length }}m
              </li>
            </ul>
          </div>
        </div>
      </article>
    </section>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="successMessage" class="success-text" data-testid="action-success">{{ successMessage }}</span>
      <span v-if="errorMessage" class="error-text" data-testid="action-error">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  boreholeCloseInfo,
  createEntry,
  downloadEntries,
  layerVerificationSummary,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const successMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const pendingMetricStatus =
  meta.pendingMetricStatus ?? meta.statuses[1]
const confirmedStatus =
  meta.confirmedMetricStatus ??
  (meta.statuses.includes('已收孔')
    ? '已收孔'
    : meta.statuses.includes('已核实')
      ? '已核实'
      : meta.statuses.includes('已确认')
        ? '已确认'
        : meta.statuses[meta.statuses.length - 1])
const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => String(row.status) === pendingMetricStatus).length },
  { label: meta.metrics[2], value: rows.value.filter((row) => String(row.status) === confirmedStatus).length },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

type VerificationSummary = ReturnType<typeof layerVerificationSummary>
type CloseInfo = ReturnType<typeof boreholeCloseInfo>

const verificationSummary = ref<VerificationSummary>([])
const closeInfos = ref<CloseInfo[]>([])

function reloadRulePanels() {
  if (meta.key === 'layer_check') {
    verificationSummary.value = layerVerificationSummary()
  }
  if (meta.key === 'borehole') {
    closeInfos.value = rows.value
      .map((row) => {
        const requestLength = Number(row['申请进尺m'])
        if (!(requestLength > 0)) {
          return null
        }
        return boreholeCloseInfo(String(row['钻孔编号'] ?? ''), requestLength)
      })
      .filter((item): item is CloseInfo => item !== null)
  }
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  successMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    successMessage.value = result.message
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
    await reload()
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    reloadRulePanels()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
