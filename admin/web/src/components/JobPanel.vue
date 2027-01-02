<script setup lang="ts">
import { computed } from 'vue'
import type { Job } from '../types'

const props = defineProps<{ job: Job; error?: string }>()
const emit = defineEmits<{ cancel: []; dismiss: [] }>()

const pct = computed(() =>
  props.job.total === 0 ? 100 : Math.round((props.job.processed / props.job.total) * 100),
)

const stateLabel = computed(() => {
  switch (props.job.state) {
    case 'running':
      return props.job.cancelRequested ? '취소 중 — 시작한 건은 마칩니다' : '진행 중'
    case 'done':
      return '완료'
    case 'cancelled':
      return '취소됨'
    default:
      return '실패'
  }
})

/** Any failure or 'check again' keeps a finished job from showing green. */
const tone = computed(() => {
  if (props.job.state === 'running') return 'running'
  if (props.job.failed > 0 || props.job.unresolved > 0) return 'partial'
  if (props.job.state === 'cancelled') return 'cancelled'
  return 'ok'
})

/** After the job ends, answer in one line whether the cleanup is done. Only unresolved and failed need another look. */
const leftover = computed(() => props.job.unresolved + props.job.failed)

/** Jobs that change nothing. Detection scans and keeps samples only; deletion is started separately from the results. Saying "cleanup complete" for it would read as a cleanup that changed nothing when the same database is scanned again. */
const READONLY_KINDS = ['orphan-scan', 'unused-scan']
const readOnly = computed(() => READONLY_KINDS.includes(props.job.kind))

/** Jobs that actually delete resources. The note about child cleanup goes only on these. */
const DELETE_KINDS = ['expired-delete', 'orphan-delete', 'sub-delete']
const deletes = computed(() => DELETE_KINDS.includes(props.job.kind))

const verdict = computed(() => {
  if (props.job.state === 'running') return ''
  // This finder keeps no result unless it read everything, so the sentence the job recorded is the answer.
  if (props.job.kind === 'unused-scan' && props.job.ok === 0) {
    return `${props.job.state === 'cancelled' ? '취소했습니다.' : '실패했습니다.'} ${props.job.summary}`
  }
  if (props.job.state === 'cancelled') {
    return leftover.value > 0
      ? `취소했습니다. 결과를 모르는 것이 ${leftover.value.toLocaleString()}건 있습니다 — 다시 조회해서 확인하세요.`
      : '취소했습니다. 시작한 건은 모두 결과가 확인됐습니다.'
  }
  if (leftover.value === 0) {
    if (!readOnly.value) return '정리가 완료되었습니다.'
    // The job describes what it found in its own words (summary); without one, only the minimal facts.
    return props.job.summary
      ? `탐지를 마쳤습니다. ${props.job.summary}`
      : '탐지를 마쳤습니다. 아래 결과를 확인하세요 — 이 작업은 아무것도 지우지 않습니다.'
  }
  const bits = []
  if (props.job.unresolved) bits.push(`판단하지 못한 것 ${props.job.unresolved.toLocaleString()}건`)
  if (props.job.failed) bits.push(`실패 ${props.job.failed.toLocaleString()}건`)
  return readOnly.value
    ? `${bits.join(' · ')} — 결과가 전부가 아닐 수 있습니다. 다시 돌리세요.`
    : `${bits.join(' · ')} — 다시 조회한 뒤 한 번 더 돌리세요.`
})

const CAT_LABEL: Record<string, string> = {
  settled: '이미 정리됨',
  excluded: '대상 아님',
  unresolved: '다시 확인',
}

/** Groups skip reasons by kind. Older records without a kind are shown as 'check again'. */
const skipGroups = computed(() => {
  const by: Record<string, { ri: string; reason: string }[]> = {}
  for (const s of props.job.skips) {
    const k = s.category ?? 'unresolved'
    ;(by[k] ||= []).push(s)
  }
  return (['unresolved', 'excluded', 'settled'] as const)
    .filter((k) => by[k]?.length)
    .map((k) => ({ key: k, label: CAT_LABEL[k], rows: by[k] }))
})
</script>

<template>
  <div class="job" :class="tone">
    <div class="head">
      <strong>{{ job.title }}</strong>
      <span class="state">{{ stateLabel }}</span>
      <span class="spacer" />
      <button v-if="job.state === 'running' && !job.cancelRequested" @click="emit('cancel')">
        취소
      </button>
      <button v-if="job.state !== 'running'" @click="emit('dismiss')">닫기</button>
    </div>

    <div class="bar" :aria-valuenow="pct" role="progressbar" aria-valuemin="0" aria-valuemax="100">
      <div class="fill" :style="{ width: pct + '%' }" />
    </div>

    <!-- Progress is shown in the job's own unit. A job that provides one does not show the engine's target count (chunks), which would not say what it counts. -->
    <div class="counts">
      <template v-if="job.progress">
        <span class="c ok">
          {{ job.progress.label }} {{ job.progress.done.toLocaleString() }}<template
            v-if="job.progress.total"> / {{ job.progress.total.toLocaleString() }}</template>
        </span>
      </template>
      <template v-else>
        <span class="c">{{ job.processed.toLocaleString() }} / {{ job.total.toLocaleString() }}</span>
        <span class="c ok" v-if="job.ok">처리 {{ job.ok.toLocaleString() }}</span>
      </template>
      <span class="c done" v-if="job.settled">이미 정리됨 {{ job.settled.toLocaleString() }}</span>
      <span class="c skip" v-if="job.excluded">대상 아님 {{ job.excluded.toLocaleString() }}</span>
      <span class="c warn" v-if="job.unresolved">다시 확인 {{ job.unresolved.toLocaleString() }}</span>
      <span class="c fail" v-if="job.failed">실패 {{ job.failed.toLocaleString() }}</span>
    </div>

    <!-- Answers in one line whether the cleanup is done. Numbers alone would leave that judgement to the administrator, who would then read untouched items as unprocessed. -->
    <p v-if="verdict" class="verdict" :class="leftover ? 'left' : 'clear'">{{ verdict }}</p>

    <p v-if="job.note" class="note">{{ job.note }}</p>
    <p v-if="error" class="err">{{ error }}</p>

    <!-- Skip reasons are material for a decision: without them the administrator cannot tell why only some items were deleted and stops trusting the list. The kinds that need another look come first. -->
    <details v-if="job.skips.length" class="detail">
      <summary>지우지 않은 것 ({{ job.skipped.toLocaleString() }}건)</summary>
      <template v-for="g in skipGroups" :key="g.key">
        <p class="grp" :class="g.key">{{ g.label }} {{ g.rows.length.toLocaleString() }}건</p>
        <ul>
          <li v-for="s in g.rows" :key="s.ri">
            <code>{{ s.ri }}</code> — {{ s.reason }}
          </li>
        </ul>
      </template>
      <p v-if="job.skipsTruncated" class="trunc">
        상세는 {{ job.skips.length }}건까지만 보관합니다. 개수는 위가 전부입니다.
      </p>
    </details>

    <details v-if="job.failures.length" class="detail fail" open>
      <summary>실패 ({{ job.failed.toLocaleString() }}건)</summary>
      <ul>
        <li v-for="f in job.failures" :key="f.ri">
          <code>{{ f.ri }}</code> — {{ f.reason }}
        </li>
      </ul>
      <p v-if="job.failuresTruncated" class="trunc">
        상세는 {{ job.failures.length }}건까지만 보관합니다. 개수는 위가 전부입니다.
      </p>
    </details>

    <!-- Only for jobs that delete. Detection and extension neither create nor delete child resources. -->
    <p v-if="deletes && job.state !== 'running' && job.ok > 0" class="after">
      지운 리소스는 목록에서 바로 사라지지만, 그 아래 자식들은 Mobius 가 뒤에서 이어서
      지웁니다. 자식이 많은 컨테이너를 지웠다면 실제 정리가 끝나기까지 시간이 더 걸립니다.
    </p>
  </div>
</template>

<style scoped>
.job {
  background: var(--panel);
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  border-radius: 0 12px 12px 0;
  box-shadow: var(--shadow);
  padding: 1rem 1.2rem;
  margin: 1.2rem 0;
}
.job.partial { border-left-color: var(--danger); }
.job.ok { border-left-color: var(--ok); }
.job.cancelled { border-left-color: var(--warn); }

.head { display: flex; align-items: center; gap: 0.7rem; margin-bottom: 0.7rem; }
.head strong { color: var(--text-strong); }
.state { font-size: 0.88rem; color: var(--muted); }
.spacer { flex: 1; }

.bar {
  height: 8px;
  background: var(--accent-wash);
  border-radius: 999px;
  overflow: hidden;
}
.fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.3s ease;
}
.job.partial .fill { background: var(--danger); }
.job.ok .fill { background: var(--ok); }
.job.cancelled .fill { background: var(--warn); }

.counts {
  display: flex;
  gap: 1rem;
  margin-top: 0.6rem;
  font-size: 0.92rem;
  font-variant-numeric: tabular-nums;
}
.counts .c { color: var(--muted); }
.counts .ok { color: var(--ok); font-weight: 600; }
/* Each kind's colour is its meaning: settled and excluded items do not use the warning colour. */
.counts .done { color: var(--ok); }
.counts .skip { color: var(--muted); }
.counts .warn { color: var(--warn); font-weight: 600; }
.counts .fail { color: var(--danger); font-weight: 600; }

.verdict { margin: 0.6rem 0 0; font-size: 0.95rem; font-weight: 600; }
.verdict.clear { color: var(--ok); }
.verdict.left { color: var(--warn); }

.grp { margin: 0.7rem 0 0.2rem; font-size: 0.9rem; font-weight: 600; color: var(--muted); }
.grp.unresolved { color: var(--warn); }
.grp.settled { color: var(--ok); }

.note { margin: 0.7rem 0 0; font-size: 0.9rem; color: var(--muted); max-width: 80ch; }
.err { margin: 0.6rem 0 0; font-size: 0.92rem; color: var(--danger); }
.after { margin: 0.8rem 0 0; font-size: 0.88rem; color: var(--muted); max-width: 80ch; }

.detail { margin-top: 0.8rem; font-size: 0.92rem; }
.detail summary { cursor: pointer; color: var(--muted); }
.detail.fail summary { color: var(--danger); font-weight: 600; }
.detail ul {
  margin: 0.5rem 0 0;
  padding-left: 1.1rem;
  max-height: 220px;
  overflow: auto;
}
.detail li { margin-bottom: 0.25rem; overflow-wrap: anywhere; }
.trunc { color: var(--muted); font-size: 0.88rem; margin: 0.4rem 0 0; }
</style>
