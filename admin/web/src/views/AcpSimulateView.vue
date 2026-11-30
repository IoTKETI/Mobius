<script setup lang="ts">
import { ref, computed } from 'vue'
import { acpSimulate } from '../api'
import { ACP_OPS, DECIDED_BY_LABEL } from '../types'
import type { AcpConfig, AcpOp, AcpSimulation, AcpVerdict } from '../types'

const props = defineProps<{ initialRi?: string | null; acp?: AcpConfig | null }>()

const ri = ref(props.initialRi ?? '')
const originsText = ref('')
const ops = ref<AcpOp[]>(['RETRIEVE', 'UPDATE', 'DELETE'])
const previewRemoved = ref(false)

const result = ref<AcpSimulation | null>(null)
const error = ref('')
const busy = ref(false)

const origins = computed(() =>
  originsText.value
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean),
)

/** Reports the server's limits (20 originators, 7 operations, 120 cells) on the screen before the request. */
const overLimit = computed(() => {
  if (origins.value.length > 20) return `원본은 20개까지입니다 (지금 ${origins.value.length}개)`
  if (ops.value.length > 7) return '연산은 7개까지입니다'
  if (origins.value.length * ops.value.length > 120)
    return `칸이 ${origins.value.length * ops.value.length}개입니다 — 120개까지입니다`
  return ''
})

function toggleOp(o: AcpOp) {
  const i = ops.value.indexOf(o)
  if (i >= 0) ops.value.splice(i, 1)
  else ops.value.push(o)
}

async function run() {
  if (!ri.value || !origins.value.length || !ops.value.length) return
  busy.value = true
  error.value = ''
  try {
    result.value = await acpSimulate({
      ri: ri.value,
      origins: origins.value,
      ops: ops.value,
      ...(previewRemoved.value ? { acpiOverride: [] } : {}),
    })
  } catch (e) {
    result.value = null
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

function cell(origin: string, op: AcpOp): AcpVerdict | undefined {
  return result.value?.matrix.find((m) => m.origin === origin && m.op === op)
}

const resolvedShown = computed(() => result.value?.resolved ?? [])

const resultOrigins = computed(() => [...new Set(result.value?.matrix.map((m) => m.origin) ?? [])])
const resultOps = computed(() => [...new Set(result.value?.matrix.map((m) => m.op) ?? [])])

/** Whether any cell passed because of the creator; the point where 'completely locked' becomes false. */
const creatorPasses = computed(
  () => result.value?.matrix.filter((m) => m.decided_by === 'creator').length ?? 0,
)
</script>

<template>
  <section>
    <h2>ACP 테스트</h2>
    <div v-if="acp && acp.discoveryFilter === 'off'" class="banner danger">
      <strong><code>acpDiscoveryFilter</code> 가 <code>off</code> 입니다.</strong>
      잠근 컨테이너의 경로가 상위 discovery 결과에 그대로 나옵니다 — 아래 판정에서
      DISCOVERY 가 “거부” 로 나와도 실제로는 경로가 보입니다. 시뮬레이션이 보호를 과장합니다.
      <em>(콘솔이 읽은 설정값 기준입니다.)</em>
    </div>
    <p class="lead">
      누가 무엇을 할 수 있는지 <strong>저장하기 전에</strong> 봅니다. 콘솔은 수퍼유저로 붙기
      때문에 HTTP 로 직접 시험해서는 정책을 검증할 수 없습니다 — 무엇을 걸든 콘솔 자신은
      통과합니다. 이 화면은 서버의 실제 판정 함수를 그대로 씁니다.
    </p>

    <div class="form">
      <label class="field wide">
        <span>리소스 경로 (ri)</span>
        <input v-model="ri" class="mono" placeholder="/Mobius/ae1/cnt1" @keyup.enter="run" />
      </label>

      <label class="field wide">
        <span>원본 (X-M2M-Origin) — 쉼표나 공백으로 구분</span>
        <input
          v-model="originsText"
          class="mono"
          placeholder="Cteam, Cdevice, Cother"
          @keyup.enter="run"
        />
      </label>

      <div class="field">
        <span>연산</span>
        <div class="ops">
          <button
            v-for="o in ACP_OPS"
            :key="o"
            class="opbtn"
            :class="{ on: ops.includes(o) }"
            @click="toggleOp(o)"
          >
            {{ o }}
          </button>
        </div>
      </div>

      <label class="check">
        <input v-model="previewRemoved" type="checkbox" />
        <span>이 리소스의 <code>acpi</code> 를 뗐다고 가정하고 보기</span>
      </label>

      <div class="actions">
        <button class="primary" :disabled="busy || !ri || !origins.length || !!overLimit" @click="run">
          {{ busy ? '판정 중…' : '판정 보기' }}
        </button>
        <span v-if="overLimit" class="limit">{{ overLimit }}</span>
      </div>
    </div>

    <p v-if="error" class="err">{{ error }}</p>

    <template v-if="result">
      <div class="meta">
        <span>생성자(<code>cr</code>): <strong class="mono">{{ result.cr || '(없음)' }}</strong></span>
        <span>
          권한 출처:
          <strong v-if="result.source === null" class="unknown">확인하지 못함</strong>
          <strong v-else>{{
            result.source === 'own'
              ? '이 리소스의 acpi'
              : result.source === 'inherited'
                ? '조상에서 상속'
                : result.source === 'override_inherited'
                  ? '가정한 값 — 뗐지만 조상 것이 걸림'
                  : result.source === 'override'
                    ? '가정한 값'
                    : 'acpi 없음 (기본 정책)'
          }}</strong>
          <template v-if="result.inherited_from">
            — <code class="mono">{{ result.inherited_from }}</code>
          </template>
        </span>
      </div>

      <!-- The stored notation and the ri it actually points to can differ. Both are shown so a valid reference stored as an absolute notation or an sri is not mistaken for a missing ACP. -->
      <details v-if="resolvedShown.length" class="resolved">
        <summary>참조하는 ACP {{ resolvedShown.length }}건</summary>
        <ul>
          <li v-for="(e, i) in resolvedShown" :key="i">
            <code class="mono">{{ e.given }}</code>
            <template v-if="e.ri && e.ri !== e.given">
              <span class="arrow">→</span><code class="mono">{{ e.ri }}</code>
            </template>
            <span v-if="!e.exists" class="missing">없음 — 이 참조는 효력이 없습니다</span>
          </li>
        </ul>
      </details>

      <!-- An unexplained 'source unknown' reads as a malfunction; the message also says what to do to see it. -->
      <p v-if="result.source === null" class="banner warnbox">
        <strong>권한 출처를 확인하지 못했습니다.</strong>
        넣으신 원본이 전부 수퍼유저이거나 이 리소스의 생성자라서, 서버가
        <code>acpi</code> 를 풀기 전에 판정을 끝냈습니다. 출처를 보려면
        <strong>그 둘이 아닌 원본을 하나 넣으세요.</strong>
        (아래 행렬 자체는 정확합니다.)
      </p>

      <p v-if="previewRemoved" class="banner warnbox">
        <strong>가정한 결과입니다 — 아직 아무것도 바뀌지 않았습니다.</strong>
        이 리소스의 <code>acpi</code> 를 뗐다고 놓고 계산한 값입니다.
        <template v-if="result.source === 'override_inherited'">
          뗀 뒤에도 <strong>조상의 ACP 가 그대로 걸립니다</strong> —
          자기 <code>acpi</code> 만 뗀 것이지 조상 것까지 뗀 것이 아닙니다.
        </template>
      </p>

      <p v-if="result.source === 'inherited' || result.source === 'override_inherited'" class="banner warnbox">
        이 리소스에는 <code>acpi</code> 가 없어 <strong>조상의 것을 씁니다.</strong>
        컨테이너의 <code>acpi</code> 는 조상과 합쳐지지 않고 <strong>가장 가까운 것 하나만</strong>
        쓰이므로, 중간 컨테이너에 <code>acpi</code> 가 생기면 AE 의 ACP 를 고쳐도 먹지 않습니다.
      </p>

      <p v-if="creatorPasses > 0" class="banner warnbox">
        <strong>생성자는 ACP 와 무관하게 통과합니다.</strong>
        아래에서 {{ creatorPasses }}칸이 그렇습니다. 어떤 ACP 를 걸어도
        <code class="mono">{{ result.cr }}</code> 는 남으므로, 이 리소스를
        “완전히 잠갔다”고 할 수 없습니다.
      </p>

      <div class="table-wrap">
        <table class="matrix">
          <thead>
            <tr>
              <th>원본 \ 연산</th>
              <th v-for="o in resultOps" :key="o">{{ o }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="og in resultOrigins" :key="og">
              <th class="mono rowh">{{ og }}</th>
              <td v-for="o in resultOps" :key="o">
                <div
                  v-if="cell(og, o)"
                  class="verdict"
                  :class="[cell(og, o)!.allowed ? 'yes' : 'no', cell(og, o)!.decided_by]"
                  :title="DECIDED_BY_LABEL[cell(og, o)!.decided_by] ?? cell(og, o)!.decided_by"
                >
                  <span class="mark">{{ cell(og, o)!.allowed ? '허용' : '거부' }}</span>
                  <span class="why">{{ cell(og, o)!.decided_by }}</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <details class="legend">
        <summary>판정 근거 읽는 법</summary>
        <dl>
          <template v-for="(v, k) in DECIDED_BY_LABEL" :key="k">
            <dt><code>{{ k }}</code></dt>
            <dd>{{ v }}</dd>
          </template>
        </dl>
      </details>

      <div v-if="result.warnings?.length" class="banner warnbox">
        <div v-for="(w, i) in result.warnings" :key="i">
          <code>{{ w.rule }}</code> {{ w.message }}
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
h2 { margin: 0 0 0.4rem; font-size: 1.6rem; letter-spacing: -0.02em; color: var(--text-strong); }
.lead { margin: 0 0 1.4rem; color: var(--muted); font-size: 1.02rem; max-width: 78ch; }
.err { color: var(--danger); margin-top: 0.8rem; }

.form {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  padding: 1.2rem 1.4rem;
  display: grid;
  gap: 1rem;
  max-width: 900px;
}
.field { display: grid; gap: 0.35rem; }
.field > span { font-size: 0.88rem; color: var(--muted); font-weight: 600; }
.field input {
  font: inherit;
  padding: 0.5rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  width: 100%;
}
.ops { display: flex; gap: 0.35rem; flex-wrap: wrap; }
.opbtn { padding: 0.3rem 0.7rem; font-size: 0.88rem; border-radius: 999px; }
.opbtn.on { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.check { display: flex; align-items: center; gap: 0.5rem; font-size: 0.95rem; }
.check input { width: 1.05rem; height: 1.05rem; accent-color: var(--accent); }
.check.off { color: var(--muted); }
.check.off em { font-style: normal; color: var(--warn); font-size: 0.9em; }
.actions { display: flex; align-items: center; gap: 1rem; }
.actions .primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.limit { color: var(--danger); font-size: 0.92rem; }

.meta {
  display: flex;
  gap: 2rem;
  flex-wrap: wrap;
  margin: 1.3rem 0 0.6rem;
  font-size: 0.95rem;
  color: var(--muted);
}
.meta strong { color: var(--text-strong); }
.meta strong.unknown { color: var(--warn); }

.resolved { margin: 0.2rem 0 0.6rem; font-size: 0.93rem; }
.resolved summary { cursor: pointer; color: var(--muted); }
.resolved ul { margin: 0.5rem 0 0; padding-left: 1.1rem; }
.resolved li { margin-bottom: 0.25rem; overflow-wrap: anywhere; }
.resolved .arrow { color: var(--muted); margin: 0 0.4rem; }
.resolved .missing { color: var(--danger); font-weight: 600; margin-left: 0.5rem; }

.banner {
  padding: 0.85rem 1.1rem;
  border-radius: 0 8px 8px 0;
  margin: 0.8rem 0;
  font-size: 0.95rem;
  max-width: 88ch;
  background: var(--accent-wash);
  border-left: 3px solid var(--warn);
}
.banner.danger { background: var(--danger-wash); border-left: 3px solid var(--danger); padding: 0.8rem 1rem; border-radius: 0 8px 8px 0; margin: 0.8rem 0; font-size: 0.95rem; max-width: 88ch; }

.table-wrap {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  overflow: auto;
  margin-top: 1rem;
}
/* Row heads are originator IDs (X-M2M-Origin). They are case-sensitive, so the header uppercase is undone: showing 'Cplantops' as 'CPLANTOPS' makes administrators copy a wrong value. Size and colour are restored to read as data. */
table.matrix th.rowh {
  text-align: left;
  font-family: var(--mono);
  font-weight: 600;
  text-transform: none;
  letter-spacing: 0;
  font-size: 0.95rem;
  color: var(--text);
  position: static;
}
.verdict {
  display: grid;
  gap: 0.1rem;
  padding: 0.35rem 0.5rem;
  border-radius: 7px;
  min-width: 96px;
}
.verdict .mark { font-weight: 700; font-size: 0.92rem; }
.verdict .why { font-size: 0.74rem; opacity: 0.85; font-family: var(--mono); }
.verdict.yes { background: var(--ok-wash, rgba(46, 160, 118, 0.14)); color: var(--ok); }
.verdict.no { background: var(--danger-wash); color: var(--danger); }
/* Cells passed by creator or superuser do not mean 'the ACP allowed it', so they are coloured separately. */
.verdict.creator, .verdict.superuser { background: var(--accent-wash); color: var(--accent-strong); }

.legend { margin-top: 1rem; font-size: 0.92rem; }
.legend summary { cursor: pointer; color: var(--muted); }
.legend dl { display: grid; grid-template-columns: max-content 1fr; gap: 0.3rem 1rem; margin: 0.6rem 0 0; }
.legend dt { font-family: var(--mono); }
.legend dd { margin: 0; color: var(--muted); }
</style>
