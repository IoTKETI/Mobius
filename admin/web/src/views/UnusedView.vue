<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { unusedLast, startUnusedScan, fmtTime, daysSince } from '../api'
import type { UnusedResult, UnusedRow } from '../types'
import { useJobRunner } from '../job'
import { bytes } from '../format'
import { riParam } from '../router'
import JobPanel from '../components/JobPanel.vue'

/**
 * Resources unused for a long time. "Find" runs the job and the screen shows only the last result (the same frame as unlinked resources).
 * It only finds. What counts as unused is decided by the server (mobius/manage/unused_scan.js).
 */
const PERIODS = [
  { months: 6, label: '6개월' },
  { months: 12, label: '1년' },
  { months: 24, label: '2년' },
  { months: 36, label: '3년' },
]
const periodLabel = (m: number) => PERIODS.find((p) => p.months === m)?.label ?? `${m}개월`

const result = ref<UnusedResult | null>(null)
const none = ref(false)
const error = ref('')
const months = ref(12)
const starting = ref(false)

async function loadLast() {
  error.value = ''
  try {
    const r = await unusedLast()
    if ('none' in r) { none.value = true; result.value = null }
    else { none.value = false; result.value = r; months.value = r.months }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

const runner = useJobRunner((job) => { if (job.kind === 'unused-scan') void loadLast() })
const running = computed(() => runner.job.value?.state === 'running')

async function scan() {
  starting.value = true
  await runner.start(() => startUnusedScan(months.value))
  starting.value = false
}

// ── Sorting and expanding ──
type Order = 'size' | 'old'
const order = ref<Order>('size')

function sorted(rows: UnusedRow[]): UnusedRow[] {
  // The server sends the largest first
  return order.value === 'size' ? rows : [...rows].sort((a, b) => (a.last < b.last ? -1 : a.last > b.last ? 1 : 0))
}

/** Rows a table shows at first. A button adds the rest: some servers have hundreds of AEs. */
const STEP = 100
const shown = ref<Record<string, number>>({})
const AE = ''
const limitOf = (key: string) => shown.value[key] ?? STEP
function more(key: string) { shown.value = { ...shown.value, [key]: limitOf(key) + STEP } }

const aeRows = computed(() => sorted(result.value?.ae.rows ?? []))
const open = ref<Set<string>>(new Set())
function toggle(pi: string) { const s = new Set(open.value); s.has(pi) ? s.delete(pi) : s.add(pi); open.value = s }
const groups = computed(() =>
  (result.value?.cnt.groups ?? []).map((g) => ({ ...g, sorted: open.value.has(g.pi) ? sorted(g.rows) : [] })),
)

/** Days are counted from the time the result was produced, not from the day the screen was opened. */
const asOf = computed(() => (result.value?.startedAt ?? '').replace(/[-:]/g, '').slice(0, 15))
const when = (iso: string) => iso.replace('T', ' ').slice(0, 16)
function days(last: string): string {
  const d = daysSince(last, asOf.value)
  return d === null ? '—' : d.toLocaleString() + '일'
}

onMounted(async () => { void runner.attach(); await loadLast() })
</script>

<template>
  <section>
    <h2>오래 쓰지 않은 리소스</h2>
    <p class="lead">
      정한 기간 동안 데이터도 변경도 없었던 AE 와 컨테이너를 찾습니다. 그 아래의 리소스까지 모두 보고,
      하나라도 활동이 있으면 목록에 넣지 않습니다. 여기서는 찾기만 하고 지우지 않습니다.
    </p>
    <p class="pg-banner">
      Mobius 는 조회를 기록하지 않습니다. 쓰지 않고 읽기만 하는 리소스도 이 목록에 나옵니다.
      정리하기 전에 쓰는 쪽에 확인하세요.
    </p>

    <div class="bar">
      <label class="pick">
        기간
        <select v-model.number="months">
          <option v-for="p in PERIODS" :key="p.months" :value="p.months">{{ p.label }}</option>
        </select>
      </label>
      <button class="primary" :disabled="starting || running" @click="scan">찾기</button>
      <span v-if="result" class="pg-muted">
        마지막 결과 — {{ periodLabel(result.months) }} 동안 활동 없음, {{ when(result.endedAt) }} (UTC)에 찾음
      </span>
    </div>

    <p v-if="error" class="pg-err">{{ error }}</p>
    <JobPanel v-if="runner.job.value" :job="runner.job.value" :error="runner.error.value" @cancel="runner.cancel" @dismiss="runner.dismiss" />
    <p v-if="none && !running" class="empty">아직 찾은 적이 없습니다. 기간을 고르고 “찾기” 를 누르세요.</p>

    <template v-if="result">
      <div class="tiles">
        <div class="tile">
          <div class="k">통째로 쓰지 않는 AE</div>
          <div class="v">{{ result.ae.count.toLocaleString() }}</div>
          <div class="s">{{ bytes(result.ae.cbs) }} · 데이터 {{ result.ae.cni.toLocaleString() }}건</div>
          <div class="s">전체 AE {{ result.checked.ae.toLocaleString() }}개 가운데</div>
        </div>
        <div class="tile">
          <div class="k">쓰는 AE 안의 쓰지 않는 컨테이너</div>
          <div class="v">{{ result.cnt.count.toLocaleString() }}</div>
          <div class="s">{{ bytes(result.cnt.cbs) }} · 데이터 {{ result.cnt.cni.toLocaleString() }}건</div>
          <div class="s">전체 컨테이너 {{ result.checked.cnt.toLocaleString() }}개 가운데</div>
        </div>
      </div>
      <p v-if="result.unreached" class="pg-muted">
        부모가 없어 확인하지 못한 AE · 컨테이너가 {{ result.unreached.toLocaleString() }}개 있습니다.
        <RouterLink class="pg-link" :to="{ name: 'judge-orphans' }">미연결 리소스</RouterLink>에서 봅니다.
      </p>
      <p v-if="result.truncated" class="pg-muted">
        목록에는 큰 것부터 일부만 남겼습니다. 위의 개수와 크기는 전체입니다.
      </p>

      <label class="pick order">
        정렬
        <select v-model="order">
          <option value="size">큰 것부터</option>
          <option value="old">오래된 것부터</option>
        </select>
      </label>

      <h3>통째로 쓰지 않는 AE</h3>
      <div v-if="aeRows.length" class="box">
        <table>
          <thead><tr><th>AE</th><th>마지막 활동</th><th class="n">지난 날</th><th class="n">컨테이너</th><th class="n">데이터</th><th class="n">크기</th></tr></thead>
          <tbody>
            <tr v-for="r in aeRows.slice(0, limitOf(AE))" :key="r.ri">
              <td class="mono path"><RouterLink class="pg-link" :to="{ name: 'ops-ae', params: { ri: riParam(r.ri) } }">{{ r.ri }}</RouterLink></td>
              <td class="mono">{{ fmtTime(r.last) }}</td>
              <td class="n">{{ days(r.last) }}</td>
              <td class="n">{{ r.below.toLocaleString() }}</td>
              <td class="n">{{ r.cni.toLocaleString() }}</td>
              <td class="n">{{ bytes(r.cbs) }}</td>
            </tr>
          </tbody>
        </table>
        <button v-if="aeRows.length > limitOf(AE)" class="more" @click="more(AE)">
          더 보기 ({{ limitOf(AE).toLocaleString() }} / {{ aeRows.length.toLocaleString() }})
        </button>
      </div>
      <p v-else class="empty small">없습니다.</p>

      <h3>쓰는 AE 안의 쓰지 않는 컨테이너</h3>
      <p class="pg-muted">부모별로 묶었습니다. 줄을 누르면 그 아래의 쓰지 않는 컨테이너가 나옵니다.</p>
      <div v-if="groups.length" class="box">
        <div v-for="g in groups" :key="g.pi" class="group">
          <button class="ghead" :aria-expanded="open.has(g.pi)" @click="toggle(g.pi)">
            <span class="mark" aria-hidden="true">{{ open.has(g.pi) ? '▾' : '▸' }}</span>
            <span class="mono path">{{ g.pi }}</span>
            <span class="num">{{ g.count.toLocaleString() }}개</span>
            <span class="num size">{{ bytes(g.cbs) }}</span>
          </button>
          <div v-if="open.has(g.pi)" class="gbody">
            <table v-if="g.sorted.length">
              <thead><tr><th>컨테이너</th><th>마지막 활동</th><th class="n">지난 날</th><th class="n">하위</th><th class="n">데이터</th><th class="n">크기</th></tr></thead>
              <tbody>
                <tr v-for="r in g.sorted.slice(0, limitOf(g.pi))" :key="r.ri">
                  <td class="mono path"><RouterLink class="pg-link" :to="{ name: 'ops-r', params: { ri: riParam(r.ri) } }">{{ r.ri.startsWith(g.pi + '/') ? r.ri.slice(g.pi.length + 1) : r.ri }}</RouterLink></td>
                  <td class="mono">{{ fmtTime(r.last) }}</td>
                  <td class="n">{{ days(r.last) }}</td>
                  <td class="n">{{ r.below.toLocaleString() }}</td>
                  <td class="n">{{ r.cni.toLocaleString() }}</td>
                  <td class="n">{{ bytes(r.cbs) }}</td>
                </tr>
              </tbody>
            </table>
            <button v-if="g.sorted.length > limitOf(g.pi)" class="more" @click="more(g.pi)">
              더 보기 ({{ limitOf(g.pi).toLocaleString() }} / {{ g.sorted.length.toLocaleString() }})
            </button>
            <p v-if="g.rows.length < g.count" class="pg-muted cutnote">크기가 작은 {{ (g.count - g.rows.length).toLocaleString() }}개는 목록에 남기지 않았습니다.</p>
          </div>
        </div>
      </div>
      <p v-else class="empty small">없습니다.</p>
    </template>
  </section>
</template>

<style scoped>
h2 { margin: 0 0 0.4rem; font-size: 1.6rem; letter-spacing: -0.02em; color: var(--text-strong); }
h3 { margin: 1.6rem 0 0.4rem; font-size: 1.15rem; color: var(--text-strong); }
.lead { margin: 0 0 0.8rem; color: var(--muted); font-size: 1.02rem; max-width: 72ch; }
.bar { display: flex; align-items: center; gap: 0.8rem; flex-wrap: wrap; margin: 1.2rem 0; }
.pick { display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.92rem; color: var(--muted); }
.pick select { font: inherit; padding: 0.35rem 0.55rem; border: 1px solid var(--border); border-radius: 7px; background: var(--panel); color: var(--text); }
.pick.order { margin-top: 1.4rem; }
.empty { color: var(--muted); padding: 3rem 0; text-align: center; font-size: 1.05rem; }
.empty.small { padding: 1rem 0; font-size: 0.95rem; }

.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 0.9rem; max-width: 760px; margin: 1.2rem 0 0.8rem; }
.tile { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow); padding: 1rem 1.1rem; }
.tile .k { font-size: 0.88rem; color: var(--muted); font-weight: 600; }
.tile .v { font-size: 2.1rem; font-weight: 650; line-height: 1.25; letter-spacing: -0.02em; color: var(--text-strong); }
.tile .s { font-size: 0.88rem; color: var(--muted); }

.box { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow); overflow: auto; max-height: 70vh; }
.path { overflow-wrap: anywhere; }
td.path { min-width: 220px; }
.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.mono:not(.path) { white-space: nowrap; }
.more { margin: 0.7rem 0.85rem; }

.group + .group { border-top: 1px solid var(--border-soft); }
.ghead { display: flex; align-items: baseline; gap: 0.7rem; width: 100%; border: none; border-radius: 0; background: none; padding: 0.65rem 0.85rem; text-align: left; }
.ghead:hover:not(:disabled) { background: var(--accent-wash); }
.ghead:focus-visible { outline-offset: -2px; }
.ghead .path { flex: 1; }
.ghead .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.ghead .size { min-width: 6.5rem; text-align: right; font-weight: 600; }
.gbody { background: var(--panel-alt); border-top: 1px solid var(--border-soft); padding-left: 1.2rem; overflow-x: auto; }
.gbody th { position: static; }
.cutnote { padding: 0 0.85rem 0.6rem; }
</style>
