<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { admin, ApiError, errorText, fmtTime } from '../api'
import type { TrashEntry } from '../types'
import { bytes, tyName } from '../format'
import ConfirmDialog from '../components/ConfirmDialog.vue'

/** 지운 리소스의 목록 · 되돌리기 · 바로 비우기. 무엇을 되돌릴 수 있는지는 서버가 정한다(mobius/trash_plan.js). */
const rows = ref<TrashEntry[]>([])
const days = ref(0)
const next = ref<number | null>(null)
const loading = ref(true)
const error = ref('')
const done = ref('')
const busy = ref(0)
const purging = ref<TrashEntry | null>(null)

async function load(append = false) {
  loading.value = true
  try {
    const p = await admin.trash(append ? next.value : null)
    rows.value = append ? rows.value.concat(p.entries) : p.entries
    days.value = p.days
    next.value = p.next
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
onMounted(() => load())

/** 거절한 까닭은 서버의 문구를 그대로 보인다 — 어느 AE 가 그 AE-ID 를 쓰는지까지 적혀 있다 */
const REFUSED = ['NOT_FOUND', 'PURGING', 'NO_PARENT', 'TYPE_CHANGED', 'AEID_TAKEN']
const why = (e: unknown) => (e instanceof ApiError && REFUSED.includes(e.code) ? e.message : errorText(e))

async function act(e: TrashEntry, fn: () => Promise<string>) {
  busy.value = e.tid
  error.value = done.value = ''
  try {
    done.value = `${e.path} — ${await fn()}`
  } catch (x) {
    error.value = `${e.path} — ${why(x)}`
  } finally {
    busy.value = 0
    await load()
  }
}

function restore(e: TrashEntry) {
  return act(e, async () => {
    const r = await admin.restoreTrash(e.tid)
    const kept = r.dropped - r.merged
    return [
      `리소스 ${r.restored.toLocaleString()}개를 되돌렸습니다.`,
      r.merged ? `컨테이너 ${r.merged.toLocaleString()}개는 새 컨테이너에 옛 데이터를 합쳤습니다.` : '',
      kept > 0 ? `${kept.toLocaleString()}개는 그 이름을 새 리소스가 쓰고 있어 되돌리지 않고 비웁니다.` : '',
    ].filter(Boolean).join(' ')
  })
}

async function purge() {
  const e = purging.value
  if (!e) return
  await act(e, async () => {
    await admin.purgeTrash(e.tid)
    return '1분 안에 지우기 시작합니다.'
  })
  purging.value = null
}

function note(e: TrashEntry): string {
  if (e.state !== 'kept') return ''
  if (!e.parent) return '부모 리소스가 없어 되돌릴 수 없습니다.'
  if (!e.exists) return ''
  return e.ty === 3
    ? '같은 이름이 다시 만들어져 있습니다. 되돌리면 옛 데이터를 새 컨테이너에 합치고, 새 컨테이너의 한도(mni·mbs)를 넘는 오래된 데이터는 지워집니다.'
    : '같은 이름이 다시 만들어져 있습니다. 되돌리면 새 것은 그대로 두고 비어 있는 하위 리소스만 되돌립니다. 하위에 다시 만든 컨테이너가 있으면 옛 데이터를 합치고, 그 한도(mni·mbs)를 넘는 오래된 데이터는 지워집니다.'
}

/** 같은 이름이나 그 위아래를 나중에 또 지운 항목이 있는가 — 목록은 최신부터라 나중 것은 모두 읽혀 있다 */
function deletedAgain(e: TrashEntry): boolean {
  const over = (a: string, b: string) => a === b || b.startsWith(a + '/')
  return rows.value.some((r) => r.tid > e.tid && (over(r.path, e.path) || over(e.path, r.path)))
}
</script>

<template>
  <section>
    <div class="pg-head"><h2>휴지통</h2><span class="pg-muted">최신부터, 시각은 UTC</span></div>
    <p class="pg-muted lead">
      지운 리소스는 {{ days }}일 동안 여기에 있다가 지워집니다. 그 안에는 지우기 전의 데이터와 구독까지 되돌릴 수 있습니다.
      구독과 데이터(cin)를 하나씩 지운 것은 여기에 오지 않습니다.
    </p>
    <p v-if="error" class="pg-err" role="alert">{{ error }}</p>
    <p v-if="done" class="pg-ok" role="status">{{ done }}</p>
    <div class="pg-card">
      <p v-if="loading && !rows.length" class="pg-muted">불러오는 중…</p>
      <p v-else-if="!rows.length" class="pg-muted">휴지통이 비어 있습니다.</p>
      <div v-else class="pg-table-wrap">
        <table>
          <thead>
            <tr><th>이름</th><th>타입</th><th>지운 때</th><th>지운 Origin</th><th class="n">데이터</th><th>비울 때</th><th /></tr>
          </thead>
          <tbody>
            <template v-for="e in rows" :key="e.tid">
              <tr :class="{ noted: note(e) }">
                <td class="path">
                  <span class="mono">{{ e.path }}</span>
                  <span v-if="e.rows > 1" class="pg-muted below">하위 {{ (e.rows - 1).toLocaleString() }}개</span>
                </td>
                <td class="t">{{ tyName(e.ty) }}</td>
                <td class="d">{{ fmtTime(e.dt) }}</td>
                <td class="who"><span v-if="e.fr === 'console'" class="t">관리자 권한</span><span v-else class="mono">{{ e.fr }}</span></td>
                <td class="n">{{ e.cins.toLocaleString() }}건<br /><span class="pg-muted">{{ bytes(e.bytes) }}</span></td>
                <td class="d"><span v-if="e.state !== 'kept'" class="pg-pill warn">{{ e.state === 'purging' ? '비우는 중' : '정리 중' }}</span><template v-else>{{ fmtTime(e.due) }}</template></td>
                <td>
                  <div class="acts">
                    <button class="primary" :disabled="busy !== 0 || e.state !== 'kept' || !e.parent" @click="restore(e)">
                      {{ busy === e.tid && !purging ? '되돌리는 중…' : '되돌리기' }}
                    </button>
                    <button class="danger" :disabled="busy !== 0 || e.state !== 'kept'" @click="purging = e">바로 비우기</button>
                  </div>
                </td>
              </tr>
              <tr v-if="note(e)" class="note"><td colspan="7">{{ note(e) }}</td></tr>
            </template>
          </tbody>
        </table>
      </div>
      <button v-if="next" :disabled="loading" @click="load(true)">더 보기</button>
    </div>

    <ConfirmDialog
      v-if="purging"
      title="휴지통에서 바로 비웁니다"
      confirm-label="비우기"
      :paths="[purging.path]"
      destructive
      :busy="busy !== 0"
      @cancel="purging = null"
      @confirm="purge"
    >
      <p class="dlg">
        데이터 {{ purging.cins.toLocaleString() }}건과 리소스 {{ purging.rows.toLocaleString() }}개를 지웁니다. 되돌릴 수 없습니다.
      </p>
      <p v-if="deletedAgain(purging)" class="dlg">
        이 이름이나 그 위아래를 나중에 또 지운 항목이 있습니다. 같은 컨테이너가 들어 있으면 이 항목을 지울 때까지의 데이터는 그 항목에서도 지워집니다.
      </p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.lead { max-width: 72ch; word-break: keep-all; }
th { white-space: nowrap; }
.path { min-width: 210px; overflow-wrap: anywhere; }
.who { min-width: 7rem; overflow-wrap: anywhere; }
.below { margin-left: 0.6rem; white-space: nowrap; }
.noted td { border-bottom: 0; }
.note td { padding-top: 0; font-size: 0.88rem; color: var(--warn); word-break: keep-all; }
.t { white-space: nowrap; }
.d { min-width: 7.2rem; font-variant-numeric: tabular-nums; }
.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.acts { display: flex; gap: 0.5rem; justify-content: flex-end; white-space: nowrap; }
.dlg { margin: 0.4rem 0; }
</style>
