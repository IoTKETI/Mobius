<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { me, errorText } from '../api'
import { splitList } from '../format'
import type { EditRule } from '../types'
import AcpRulesEditor from './AcpRulesEditor.vue'
import { TEMPLATES, toPrivileges, withAei } from './acp_templates'

/**
 * Creates child resources: containers, subscriptions and ACPs under an AE; containers, subscriptions and cins under a container.
 * Every write goes out with the owning AE's Origin (the server decides it); this screen only collects the values.
 * For an ACP the first pv rule is pre-filled with the AE's aei, as in AcpCreateView: once an ACP applies, the creator must be listed too.
 */
const props = defineProps<{ parent: string; parentTy: number; aei: string }>()
const emit = defineEmits<{ created: [] }>()

type Kind = 'cnt' | 'sub' | 'acp' | 'cin'
const kinds = computed<{ kind: Kind; ty: number; label: string }[]>(() =>
  props.parentTy === 2
    ? [{ kind: 'cnt', ty: 3, label: '컨테이너' }, { kind: 'sub', ty: 23, label: '구독' }, { kind: 'acp', ty: 1, label: 'ACP' }]
    : [{ kind: 'cnt', ty: 3, label: '컨테이너' }, { kind: 'sub', ty: 23, label: '구독' }, { kind: 'cin', ty: 4, label: 'cin' }],
)
const open = ref<Kind | null>(null)
const busy = ref(false)
const error = ref('')
const ok = ref('')

const rn = ref('')
const lbl = ref('')
const mni = ref('')
const mbs = ref('')
const nu = ref('')
const net = ref('3')
const con = ref('')
const pv = ref<EditRule[]>([])
const pvs = ref<EditRule[]>([])

function reset() {
  rn.value = ''; lbl.value = ''; mni.value = ''; mbs.value = ''; nu.value = ''; net.value = '3'; con.value = ''
  pv.value = withAei(TEMPLATES[0].pv.map((r) => ({ ...r })), props.aei)
  pvs.value = withAei([{ acor: '', acop: 63 }], props.aei)
}
reset()
watch(() => [props.aei, props.parent], reset)

const rnOk = computed(() => /^[A-Za-z0-9_-]{1,64}$/.test(rn.value))
const ready = computed(() => {
  if (open.value === 'cin') return con.value !== ''
  if (!rnOk.value) return false
  if (open.value === 'sub') return splitList(nu.value).length > 0
  return true
})

function toggle(k: Kind) {
  open.value = open.value === k ? null : k
  error.value = ''
  ok.value = ''
}

function attrs(): Record<string, unknown> {
  const a: Record<string, unknown> = {}
  if (open.value === 'cin') {
    a.con = con.value
    return a
  }
  a.rn = rn.value
  if (open.value === 'cnt') {
    if (lbl.value.trim()) a.lbl = splitList(lbl.value)
    if (mni.value.trim()) a.mni = Number(mni.value)
    if (mbs.value.trim()) a.mbs = Number(mbs.value)
  } else if (open.value === 'sub') {
    a.nu = splitList(nu.value)
    const nets = splitList(net.value).map(Number).filter((n) => Number.isInteger(n))
    if (nets.length) a.enc = { net: nets }
  } else if (open.value === 'acp') {
    a.pv = toPrivileges(pv.value)
    a.pvs = toPrivileges(pvs.value)
  }
  return a
}

async function submit() {
  const k = kinds.value.find((x) => x.kind === open.value)
  if (!k) return
  busy.value = true
  error.value = ''
  ok.value = ''
  try {
    await me.create(props.parent, k.ty, attrs())
    ok.value = `${k.label}을(를) 만들었습니다.`
    reset()
    emit('created')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="pg-card">
    <h3>하위 리소스 만들기</h3>
    <div class="pg-row">
      <button v-for="k in kinds" :key="k.kind" :class="{ primary: open === k.kind }" @click="toggle(k.kind)">{{ k.label }}</button>
    </div>
    <form v-if="open" class="pg-form form" @submit.prevent="submit">
      <label v-if="open !== 'cin'" class="pg-field"><span>이름 (rn)</span><input v-model.trim="rn" class="mono" placeholder="영문·숫자·_·- 64자 이하" /></label>
      <template v-if="open === 'cnt'">
        <label class="pg-field"><span>라벨 (lbl, 쉼표로)</span><input v-model="lbl" /></label>
        <label class="pg-field"><span>mni (최대 개수, 비우면 기본)</span><input v-model.trim="mni" inputmode="numeric" /></label>
        <label class="pg-field"><span>mbs (최대 바이트, 비우면 기본)</span><input v-model.trim="mbs" inputmode="numeric" /></label>
      </template>
      <template v-if="open === 'sub'">
        <label class="pg-field"><span>알림 받을 주소 (nu, 쉼표로)</span><input v-model="nu" class="mono" placeholder="mqtt://host/topic" /></label>
        <label class="pg-field"><span>알림 조건 (enc.net 숫자, 쉼표로 — 3 은 자식 생성)</span><input v-model="net" class="mono" /></label>
      </template>
      <label v-if="open === 'cin'" class="pg-field"><span>내용 (con)</span><input v-model="con" /></label>
      <template v-if="open === 'acp'">
        <p class="pg-muted">첫 규칙에 이 AE 의 aei <code class="mono">{{ aei }}</code> 를 넣어 두었습니다. 빼면 AE 가 자기 리소스에서 막힙니다.</p>
        <AcpRulesEditor v-model="pv" title="pv — 지켜지는 리소스의 권한" placeholder="Cteam, Cmaint" empty-note="규칙이 없으면 아무도 통과하지 못합니다." />
        <AcpRulesEditor v-model="pvs" title="pvs — 이 ACP 를 고칠 권한" placeholder="Cowner" empty-note="규칙이 없으면 아무도 못 고칩니다." />
      </template>
      <div class="pg-actions">
        <button class="primary" type="submit" :disabled="busy || !ready">{{ busy ? '만드는 중…' : '만들기' }}</button>
      </div>
    </form>
    <p v-if="error" class="pg-err">{{ error }}</p>
    <p v-if="ok" class="pg-ok">{{ ok }}</p>
  </div>
</template>

<style scoped>
.form { margin-top: 0.9rem; max-width: 760px; }
</style>
