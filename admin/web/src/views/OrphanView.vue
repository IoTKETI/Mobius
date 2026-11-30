<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { orphanLast, startOrphanScan, startOrphanDelete, startCinMissingDelete, fmtTime } from '../api'
import type { OrphanRow, OrphanScanResult, WriteInfo } from '../types'
import { useJobRunner } from '../job'
import JobPanel from '../components/JobPanel.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'

/** Unconnected resources (orphan in the code). There is no live scan: "start detection" runs a job and the screen shows only the last result file. */
defineProps<{ write: WriteInfo }>()

const result = ref<OrphanScanResult | null>(null)
const none = ref(false)
const error = ref('')
const loading = ref(false)
const scanCap = ref(200000)

async function loadLast() {
  loading.value = true
  error.value = ''
  // Re-reading the result clears the selection. An ri left in the selection that is no longer on screen (from an older scan) would show "N selected" with no checked row.
  selected.value = new Set()
  try {
    const r = await orphanLast()
    if ('none' in r) { none.value = true; result.value = null }
    else { none.value = false; result.value = r }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

const runner = useJobRunner(() => { void loadLast() })
const starting = ref(false)
const confirming = ref(false)

/**
 * With resume, the scan continues from where the last result stopped.
 *
 * The cap is how much one run reads. On a large lookup table one run sees only the beginning, so resuming is how the rest gets scanned.
 */
/** The note under the tile. Nothing is added when nothing was found; that fact is the whole answer. If the sample was truncated, that matters most (the number is not everything); otherwise it says what to do next. */
const orphanNote = computed(() => {
  if (!result.value?.orphans.length) return ''
  return result.value.sampleTruncated
    ? `표본 ${result.value.sampleCap.toLocaleString()}건에서 멈췄습니다 — 실제로는 더 있습니다`
    : '아래에서 골라 지울 수 있습니다'
})

const cinNote = computed(() => {
  const s = result.value?.lookupOnlyCin
  if (!s?.rows.length) return ''
  return s.sampleTruncated
    ? `표본 ${result.value!.sampleCap.toLocaleString()}건에서 멈췄습니다 — 실제로는 더 있습니다`
    : '목록에만 있고 내용이 없습니다. 검색 결과에도 나오지 않습니다'
})

/** The sum of rows read by both stages. It must match 'scanned rows' in the job panel, or the screen says two different things. */
const scannedRows = computed(() =>
  result.value ? result.value.scanned + result.value.lookupOnlyCin.scanned : 0,
)

async function scan(resume = false) {
  starting.value = true
  await runner.start(() => startOrphanScan({ scanCap: scanCap.value, sampleCap: 1000, resume }))
  starting.value = false
}

// ── Selection and deletion ──
const selected = ref<Set<string>>(new Set())
const rows = computed<OrphanRow[]>(() => result.value?.orphans ?? [])
function toggle(ri: string) { const s = new Set(selected.value); s.has(ri) ? s.delete(ri) : s.add(ri); selected.value = s }
const allSelected = computed(() => rows.value.length > 0 && rows.value.every((r) => selected.value.has(r.ri)))
function toggleAll() { selected.value = allSelected.value ? new Set() : new Set(rows.value.map((r) => r.ri)) }
const selectedList = computed(() => [...selected.value])

async function runDelete() {
  starting.value = true
  const ok = await runner.start(() => startOrphanDelete(selectedList.value))
  starting.value = false
  confirming.value = false
  if (ok) selected.value = new Set()
}

// ── Data without content: selection and deletion ──
// Not mixed with the selection of the table above: the two lists are different defects with different delete jobs.
const selectedCin = ref<Set<string>>(new Set())
const cinRows = computed(() => result.value?.lookupOnlyCin.rows ?? [])
function toggleCin(ri: string) {
  const s = new Set(selectedCin.value)
  s.has(ri) ? s.delete(ri) : s.add(ri)
  selectedCin.value = s
}
const allCinSelected = computed(
  () => cinRows.value.length > 0 && cinRows.value.every((r) => selectedCin.value.has(r.ri)),
)
function toggleAllCin() {
  selectedCin.value = allCinSelected.value ? new Set() : new Set(cinRows.value.map((r) => r.ri))
}
const selectedCinList = computed(() => [...selectedCin.value])
const confirmingCin = ref(false)

async function runCinDelete() {
  starting.value = true
  const ok = await runner.start(() => startCinMissingDelete(selectedCinList.value))
  starting.value = false
  confirmingCin.value = false
  if (ok) selectedCin.value = new Set()
}

function typeLabel(ty: number): string {
  const raw = result.value?.typeNames?.[String(ty)] ?? ''
  if (!raw) return `ty${ty}`
  const bare = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw
  return bare.toUpperCase()
}
function rootOf(pi: string): string {
  const parts = pi.split('/').filter(Boolean)
  return parts.length >= 2 ? '/' + parts.slice(0, 2).join('/') : pi
}
function when(iso: string | null): string { return iso ? iso.replace('T', ' ').slice(0, 19) : '—' }

onMounted(async () => { void runner.attach(); await loadLast() })
</script>

<template>
  <section>
    <h2>미연결 리소스</h2>
    <p class="lead">
      부모(<code>pi</code>)가 <code>lookup</code> 에 없어 트리에서 닿을 수 없는 행입니다. 조회로는
      나오지 않지만 DB 에는 남아 공간을 차지하고, 컨테이너 카운터를 어긋나게 합니다.
      <strong>화면을 열어도 훑지 않습니다</strong> — 탐지는 작업으로 돌리고, 마지막 결과만 보여 줍니다.
    </p>

    <div class="caution">
      <strong>아래 숫자는 “끊긴 지점”의 표본입니다 — 총량이 아닙니다.</strong>
      <p>
        상한(기본 20만 행)까지만 훑고 표본 1,000건까지만 남깁니다. 끊긴 컨테이너 하나 아래에
        CIN 수백만 건이 있을 수 있습니다. 끊긴 지점을 지우면 그 자식들이 다음 탐지에서 새
        미연결 리소스로 올라옵니다.
      </p>
    </div>

    <div class="actionbar top">
      <label class="days-pick">
        훑을 상한
        <select v-model.number="scanCap">
          <option :value="50000">5만 행</option>
          <option :value="200000">20만 행</option>
          <option :value="1000000">100만 행</option>
        </select>
      </label>
      <!-- Resume appears only when a stopping point remains. The cap is how much one run reads, so on a table larger than the cap, without this button only the beginning would be seen again and again. -->
      <button v-if="result?.resumable" class="primary" :disabled="starting" @click="scan(true)">
        이어서 훑기
      </button>
      <button :class="{ primary: !result?.resumable }" :disabled="starting" @click="scan(false)">
        {{ result ? '처음부터 다시' : '탐지 시작' }}
      </button>
      <span class="muted" v-if="result">마지막 탐지 {{ when(result.endedAt) }} · 누적 {{ scannedRows.toLocaleString() }}행 훑음<template v-if="result.runs > 1"> ({{ result.runs }}회)</template>
        <span v-if="result.complete" class="oktext">· 표 전체를 다 봤습니다</span>
        <span v-else-if="result.resumable" class="warntext">· 아직 남았습니다</span>
        <span v-else-if="result.scanCapped" class="warntext">· 상한에서 멈춤</span>
        <span v-if="result.cancelled" class="warntext">· 취소됨</span>
      </span>
    </div>

    <p v-if="error" class="err">{{ error }}</p>

    <JobPanel v-if="runner.job.value" :job="runner.job.value" :error="runner.error.value" @cancel="runner.cancel" @dismiss="runner.dismiss" />

    <p v-if="none && !loading" class="empty">아직 탐지한 적이 없습니다. “탐지 시작” 을 누르세요.</p>

    <template v-if="result">
      <div class="tiles">
        <!-- No note when the count is 0: that fact is the whole answer. Sample caps and unknown causes matter only when something was found. -->
        <div class="tile">
          <div class="k">끊긴 지점</div>
          <div class="v">
            <template v-if="result.orphans.length">{{ result.orphans.length.toLocaleString() }}<span v-if="result.sampleTruncated">+</span></template>
            <template v-else>없음</template>
          </div>
          <div class="s" v-if="orphanNote">{{ orphanNote }}</div>
        </div>
        <div class="tile">
          <div class="k">내용이 없는 데이터</div>
          <div class="v">
            <template v-if="result.lookupOnlyCin.rows.length">{{ result.lookupOnlyCin.rows.length.toLocaleString() }}<span v-if="result.lookupOnlyCin.sampleTruncated">+</span></template>
            <template v-else>없음</template>
          </div>
          <div class="s" v-if="cinNote">{{ cinNote }}</div>
        </div>
      </div>

      <p v-if="!write.enabled" class="note ro">조회 전용으로 떠 있습니다. 삭제를 쓰려면 <code>conf.json</code> 에 <code>csebaseport</code>(또는 <code>adminCsePort</code>)를 넣어 Mobius 주소를 알려 줍니다.</p>

      <div v-if="write.enabled && selected.size" class="actionbar">
        <strong>{{ selected.size.toLocaleString() }}건 선택</strong>
        <button class="link" @click="selected = new Set()">선택 해제</button>
        <span class="spacer" />
        <button class="danger" @click="confirming = true">삭제 ({{ selected.size.toLocaleString() }}건)</button>
      </div>

      <div v-if="rows.length" class="table-wrap">
        <table>
          <thead>
            <tr>
              <th class="cb"><input type="checkbox" :checked="allSelected" :disabled="!write.enabled" aria-label="전체 선택" @change="toggleAll" /></th>
              <th>URI (ri)</th><th>타입</th><th>사라진 부모 (pi)</th><th>어느 서브트리</th><th>생성 (ct)</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.ri" :class="{ picked: selected.has(r.ri) }">
              <td class="cb"><input type="checkbox" :checked="selected.has(r.ri)" :disabled="!write.enabled" :aria-label="r.ri + ' 선택'" @change="toggle(r.ri)" /></td>
              <td class="mono path">{{ r.ri }}</td>
              <td><span class="ty">{{ typeLabel(r.ty) }}</span></td>
              <td class="mono path missing">{{ r.pi }}</td>
              <td class="mono root">{{ rootOf(r.pi) }}</td>
              <td class="mono muted">{{ fmtTime(r.ct) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="empty">표본에 미연결 리소스가 없습니다<span v-if="result.scanCapped"> (상한까지는 — 뒤에 더 있을 수 있습니다)</span>.</p>

      <h3>내용이 없는 데이터</h3>
      <!-- Readers of this screen cannot reach the internal hand-off document, so what it said is written here. -->
      <p class="sub">
        리소스 목록에는 줄이 있는데 실제 데이터가 없는 것들입니다. 부모는 멀쩡히 있습니다 —
        부모가 없어진 것은 위의 “끊긴 지점” 입니다. 검색 결과에는 나오지 않고, 경로로 직접 열면
        만든 시각 같은 정보만 있고 내용은 비어 있습니다(2026-09-07 로컬 실측).
      </p>
      <p class="sub">
        지워도 잃을 것은 없습니다. 내용은 이미 사라졌고 남은 것은 그것을 가리키던 목록 줄뿐입니다.
        왜 이렇게 됐는지는 아직 확인되지 않아 <strong>자동으로 지우지는 않습니다</strong> —
        골라서 지우는 것은 사람이 합니다.
      </p>

      <p v-if="!write.enabled" class="note ro">조회 전용으로 떠 있어 삭제를 쓸 수 없습니다.</p>

      <div v-if="write.enabled && selectedCin.size" class="actionbar">
        <strong>{{ selectedCin.size.toLocaleString() }}건 선택</strong>
        <button class="link" @click="selectedCin = new Set()">선택 해제</button>
        <span class="spacer" />
        <button class="danger" @click="confirmingCin = true">삭제 ({{ selectedCin.size.toLocaleString() }}건)</button>
      </div>

      <div v-if="cinRows.length" class="table-wrap short">
        <table>
          <thead>
            <tr>
              <th class="cb"><input type="checkbox" :checked="allCinSelected" :disabled="!write.enabled" aria-label="전체 선택" @change="toggleAllCin" /></th>
              <th>URI (ri)</th><th>부모 (pi)</th><th>생성 (ct)</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in cinRows" :key="r.ri" :class="{ picked: selectedCin.has(r.ri) }">
              <td class="cb"><input type="checkbox" :checked="selectedCin.has(r.ri)" :disabled="!write.enabled" :aria-label="r.ri + ' 선택'" @change="toggleCin(r.ri)" /></td>
              <td class="mono path">{{ r.ri }}</td><td class="mono path">{{ r.pi }}</td><td class="mono muted">{{ fmtTime(r.ct) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="empty small">표본에 없습니다.</p>
    </template>

    <ConfirmDialog v-if="confirming" title="미연결 리소스를 삭제합니다" :confirm-label="`${selected.size.toLocaleString()}건 삭제`" :paths="selectedList" destructive :busy="starting" @cancel="confirming = false" @confirm="runDelete">
      <p class="dlg">되돌릴 수 없습니다. 삭제 직전에 부모가 여전히 없는지 다시 확인해서, 그사이 부모가 되살아난 것은 건너뜁니다.</p>
      <p class="dlg warn"><strong>한 번에 다 끝나지 않습니다.</strong> 끊긴 지점을 지우면 그 자식들이 새로 미연결 리소스가 되어 다음 탐지에 올라옵니다. 탐지 → 삭제를 반복해야 합니다.</p>
    </ConfirmDialog>

    <ConfirmDialog v-if="confirmingCin" title="내용이 없는 데이터를 삭제합니다" :confirm-label="`${selectedCin.size.toLocaleString()}건 삭제`" :paths="selectedCinList" destructive :busy="starting" @cancel="confirmingCin = false" @confirm="runCinDelete">
      <p class="dlg">내용은 이미 없습니다. 그것을 가리키던 목록 줄을 지웁니다 — 잃을 데이터가 없습니다.</p>
      <p class="dlg">삭제 직전에 내용이 여전히 없는지 다시 확인해서, 그사이 되살아난 것은 건너뜁니다.</p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
h2 {
  margin: 0 0 0.4rem;
  font-size: 1.6rem;
  letter-spacing: -0.02em;
  color: var(--text-strong);
}
.lead { margin: 0 0 1.2rem; color: var(--muted); font-size: 1.02rem; max-width: 72ch; }
.err { color: var(--danger); font-size: 1rem; }
.empty { color: var(--muted); padding: 3rem 0; text-align: center; font-size: 1.05rem; }

/* "3 items" can look minor when in fact millions of rows may be unreachable. That changes the administrator's decision, so it is set apart visually from the explanation box. */
.caution {
  background: var(--danger-wash);
  border: 1px solid var(--border);
  border-left: 3px solid var(--danger);
  border-radius: 0 10px 10px 0;
  padding: 1rem 1.2rem;
  margin-bottom: 1.4rem;
  max-width: 82ch;
}
.caution > strong { display: block; margin-bottom: 0.5rem; color: var(--text-strong); }
.caution p { margin: 0 0 0.6rem; font-size: 0.95rem; }
.caution p:last-child { margin-bottom: 0; }

.tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0.9rem;
  max-width: 700px;
}
.tile {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  padding: 1rem 1.1rem;
}
.tile .k {
  font-size: 0.8rem;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.07em;
  font-weight: 600;
}
.tile .v {
  font-size: 2.1rem;
  font-weight: 650;
  line-height: 1.25;
  letter-spacing: -0.02em;
  color: var(--text-strong);
}
.tile .s { font-size: 0.88rem; color: var(--muted); }
.tile .s.warn { color: var(--warn); font-weight: 600; }

.table-wrap {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  overflow: auto;
  max-height: 62vh;
  margin-top: 1.4rem;
}

.path { max-width: 430px; overflow-wrap: anywhere; font-size: 0.95rem; }
.path.missing { color: var(--danger); }
.root { color: var(--muted); }
.ty {
  font-size: 0.8rem;
  font-weight: 600;
  border: 1px solid var(--accent);
  color: var(--accent-strong);
  background: var(--accent-wash);
  border-radius: 5px;
  padding: 0.1rem 0.45rem;
  white-space: nowrap;
}
.muted { color: var(--muted); }

.footer {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 1.1rem 0;
  font-size: 0.95rem;
}
.note { color: var(--muted); font-size: 0.92rem; margin: 0.9rem 0; max-width: 72ch; }
.note.ro { border-left: 3px solid var(--warn); padding-left: 0.8rem; }

.actionbar {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  flex-wrap: wrap;
  margin: 1rem 0;
  padding: 0.8rem 1rem;
  background: var(--accent-wash);
  border: 1px solid var(--accent);
  border-radius: 10px;
}
.actionbar strong { color: var(--accent-strong); }
.actionbar .spacer { flex: 1; }
.actionbar .link {
  border: none;
  background: none;
  color: var(--muted);
  text-decoration: underline;
  padding: 0;
  font-size: 0.92rem;
}
.actionbar .danger {
  background: var(--danger);
  border-color: var(--danger);
  color: #fff;
  font-weight: 600;
}

.cb { width: 2.4rem; text-align: center; }
.cb input { width: 1.05rem; height: 1.05rem; accent-color: var(--accent); cursor: pointer; }
.cb input:disabled { cursor: not-allowed; opacity: 0.35; }
tr.picked td { background: var(--accent-wash); }

.dlg { margin: 0 0 0.6rem; font-size: 0.97rem; }
.dlg.warn { color: var(--danger); }

h3 { margin: 1.8rem 0 0.2rem; font-size: 1.15rem; color: var(--text-strong); }
.sub { margin: 0 0 0.8rem; color: var(--muted); font-size: 0.95rem; max-width: 78ch; }
.actionbar.top { background: var(--panel); border-color: var(--border); }
.actionbar .primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.warntext { color: var(--warn); font-weight: 600; }
.oktext { color: var(--ok); font-weight: 600; }
.table-wrap.short { max-height: 36vh; }
.empty.small { padding: 1rem 0; font-size: 0.95rem; }
.days-pick { font-size: 0.92rem; color: var(--muted); display: flex; align-items: center; gap: 0.4rem; }
.days-pick select { font: inherit; padding: 0.3rem 0.5rem; border: 1px solid var(--border); border-radius: 7px; background: var(--panel); color: var(--text); }
</style>
