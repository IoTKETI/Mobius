<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { me, admin as adminApi, errorText, etAfterDays, fmtTime } from '../api'
import { tyName, parentOf, aeRiOf, stringList, splitList } from '../format'
import { riParam } from '../router'
import { trashDays } from '../session'
import type { AcpPrivileges, EditRule, MyAe, ResourceView, TreeRow } from '../types'
import AttrTable from './AttrTable.vue'
import AcpiPanel from './AcpiPanel.vue'
import ChildForms from './ChildForms.vue'
import AcpRulesEditor from './AcpRulesEditor.vue'
import { fromPrivileges, toPrivileges } from './acp_templates'

/**
 * 리소스 한 건의 보기·고치기·지우기 — 사용자(`/api/me`)와 관리자(`/api/admin`)가 같이 쓴다. AE 화면과 리소스 화면은
 * 이 컴포넌트를 얇게 감싼다. 관리자는 지우기·만료 늘리기·acpi 복구만 한다(만들기·고치기는 소유 AE 의 몫).
 */
const props = defineProps<{ admin: boolean; ri: string }>()
const router = useRouter()
const api = computed(() => (props.admin ? adminApi : me))

const res = ref<ResourceView | null>(null)
const children = ref<TreeRow[]>([])
const next = ref<string | null>(null)
const myAes = ref<MyAe[]>([])
const acpCandidates = ref<string[]>([])
const loading = ref(false)
const error = ref('')

const ty = computed(() => res.value?.ty ?? 0)
const attrs = computed<Record<string, unknown>>(() => {
  const b = res.value?.body
  const k = b ? Object.keys(b)[0] : ''
  return (k && b ? b[k] : {}) ?? {}
})
const aei = computed(() => {
  if (ty.value === 2) return String(attrs.value.aei ?? '')
  const ae = myAes.value.find((a) => a.ri === aeRiOf(props.ri))
  return ae ? ae.aei : ''
})
const acpiList = computed(() => stringList(attrs.value.acpi))
const others = computed(() => res.value?.otherCreators ?? [])

async function load() {
  loading.value = true
  error.value = ''
  res.value = null
  children.value = []
  next.value = null
  try {
    if (!props.admin) myAes.value = (await me.aes()).aes
    const r = await api.value.resource(props.ri)
    res.value = r
    if (r.ty !== 4) {
      const t = await api.value.tree(props.ri)
      children.value = t.rows
      next.value = t.next
    }
    // acpi 후보 — 이 AE 아래의 ACP
    acpCandidates.value = []
    if (r.ty === 2 || r.ty === 3) {
      const aeRi = aeRiOf(props.ri)
      const t = r.ty === 2 ? { rows: children.value } : await api.value.tree(aeRi)
      acpCandidates.value = t.rows.filter((r) => r.ty === 1).map((r) => r.ri)
    }
    resetEdit()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}

async function more() {
  if (!next.value) return
  try {
    const t = await api.value.tree(props.ri, next.value)
    children.value = children.value.concat(t.rows)
    next.value = t.next
  } catch (e) {
    error.value = errorText(e)
  }
}

watch(() => [props.ri, props.admin], load, { immediate: true })

// ── 이동 ──────────────────────────────────────────────────────────────────
function linkOf(row: { ri: string; ty: number; sri?: string }) {
  if (row.ty === 2) return props.admin ? { name: 'ops-ae', params: { ri: riParam(row.ri) } } : { name: 'me-ae', params: { aei: row.sri ?? '' } }
  return { name: props.admin ? 'ops-r' : 'me-r', params: { ri: riParam(row.ri) } }
}
const upLink = computed(() => {
  const p = parentOf(props.ri)
  if (!p || p.split('/').filter(Boolean).length < 2) return props.admin ? { name: 'ops-aes' } : { name: 'me-aes' }
  if (p.split('/').filter(Boolean).length === 2) {
    if (props.admin) return { name: 'ops-ae', params: { ri: riParam(p) } }
    const ae = myAes.value.find((a) => a.ri === p)
    return ae ? { name: 'me-ae', params: { aei: ae.aei } } : { name: 'me-aes' }
  }
  return { name: props.admin ? 'ops-r' : 'me-r', params: { ri: riParam(p) } }
})
const cinLink = computed(() => ({ name: props.admin ? 'ops-cin' : 'me-cin', params: { ri: riParam(props.ri) } }))

// ── 고치기 (사용자) ───────────────────────────────────────────────────────
const editOpen = ref(false)
const eLbl = ref('')
const ePoa = ref('')
const eRr = ref(false)
const eMni = ref('')
const eMbs = ref('')
const ePv = ref<EditRule[]>([])
const editBusy = ref(false)
const editError = ref('')
const editOk = ref('')

function resetEdit() {
  const a = attrs.value
  eLbl.value = stringList(a.lbl).join(', ')
  ePoa.value = stringList(a.poa).join(', ')
  eRr.value = a.rr === true || a.rr === 'true'
  eMni.value = a.mni === undefined ? '' : String(a.mni)
  eMbs.value = a.mbs === undefined ? '' : String(a.mbs)
  // 규칙의 acor · acop 밖 항목(acco 의 시간 · IP 조건 등)은 fromPrivileges 가 들고 있다가 저장할 때 toPrivileges 가 그대로 붙인다
  ePv.value = fromPrivileges(a.pv as AcpPrivileges | undefined)
}
const editable = computed(() => !props.admin && [1, 2, 3].includes(ty.value))

async function saveEdit() {
  editBusy.value = true
  editError.value = ''
  editOk.value = ''
  const a: Record<string, unknown> = {}
  if (ty.value === 2) {
    a.lbl = splitList(eLbl.value)
    a.poa = splitList(ePoa.value)
    a.rr = eRr.value
  } else if (ty.value === 3) {
    a.lbl = splitList(eLbl.value)
    if (eMni.value.trim()) a.mni = Number(eMni.value)
    if (eMbs.value.trim()) a.mbs = Number(eMbs.value)
  } else if (ty.value === 1) {
    a.pv = toPrivileges(ePv.value)
  }
  try {
    await me.update(props.ri, a)
    editOk.value = '저장했습니다.'
    await load()
  } catch (e) {
    editError.value = errorText(e)
  } finally {
    editBusy.value = false
  }
}

// ── 지우기 ────────────────────────────────────────────────────────────────
const delOpen = ref(false)
const delAei = ref('')
const delBusy = ref(false)
const delError = ref('')
/** cin 과 구독은 휴지통에 두지 않는다 */
const undoText = computed(() => {
  if (trashDays.value <= 0 || ty.value === 4 || ty.value === 23) return '되돌릴 수 없습니다.'
  return `보관 기간(${trashDays.value}일) 안에는 ${props.admin ? '' : '관리자가 '}휴지통에서 되돌릴 수 있습니다.`
})
const delReady = computed(() => (ty.value === 2 ? delAei.value === aei.value && aei.value !== '' : true))

async function doDelete() {
  delBusy.value = true
  delError.value = ''
  try {
    if (props.admin) await adminApi.removeResource(props.ri)
    else await me.remove(props.ri, ty.value === 2 ? delAei.value : undefined)
    await router.push(ty.value === 2 ? (props.admin ? { name: 'ops-aes' } : { name: 'me-aes' }) : upLink.value)
  } catch (e) {
    delError.value = errorText(e)
  } finally {
    delBusy.value = false
  }
}

// ── 만료 늘리기 (관리자) ──────────────────────────────────────────────────
const etBusy = ref(false)
const etError = ref('')
const etOk = ref('')
async function extend(days: number) {
  etBusy.value = true
  etError.value = ''
  etOk.value = ''
  try {
    await adminApi.extendExpiry(props.ri, etAfterDays(days))
    etOk.value = `만료를 ${days}일 뒤로 늘렸습니다.`
    await load()
  } catch (e) {
    etError.value = errorText(e)
  } finally {
    etBusy.value = false
  }
}

// 다른 리소스로 옮겨 가면(같은 컴포넌트가 다시 쓰인다) 앞 리소스의 고치기 · 지우기 칸과 결과 문구를 닫는다.
// 지우기 확인 칸이 열린 채 남으면 새 리소스를 한 번 눌러 지우게 된다. load() 는 저장 뒤에도 불리므로 여기서 한다
watch(
  () => props.ri,
  () => {
    editOpen.value = false
    editOk.value = ''
    editError.value = ''
    delOpen.value = false
    delAei.value = ''
    delError.value = ''
    etOk.value = ''
    etError.value = ''
  },
)
</script>

<template>
  <section>
    <p class="pg-muted"><RouterLink class="pg-link" :to="upLink">← 위로</RouterLink></p>
    <p v-if="loading" class="pg-muted">불러오는 중…</p>
    <p v-if="error" class="pg-err">{{ error }}</p>

    <template v-if="res">
      <div class="pg-head">
        <h2>{{ String(attrs.rn ?? ri) }}</h2>
        <span class="pg-pill">{{ tyName(ty) }}</span>
        <span class="pg-spacer" />
        <RouterLink v-if="ty === 2 && !admin && aei" class="pg-link" :to="{ name: 'me-guide', params: { aei } }">기기 연동 안내</RouterLink>
        <RouterLink v-if="ty === 3" class="pg-link" :to="cinLink">cin 보기</RouterLink>
      </div>
      <p class="pg-muted"><code class="mono">{{ ri }}</code></p>

      <div v-if="ty === 2 && others.length" class="pg-banner">
        <strong>다른 원본이 이 AE 아래에 만든 리소스가 있습니다.</strong>
        그 리소스는 콘솔에서 고치거나 지울 수 없습니다(조회는 됩니다).
        <ul>
          <li v-for="o in others" :key="o.cr"><code class="mono">{{ o.cr }}</code> — {{ o.n }}건</li>
        </ul>
      </div>

      <div class="pg-card">
        <h3>속성</h3>
        <AttrTable :attrs="attrs" />
      </div>

      <div v-if="ty !== 4" class="pg-card">
        <h3>하위 리소스 <span v-if="ty === 3" class="pg-muted">(cin 은 “cin 보기”)</span></h3>
        <p v-if="!children.length" class="pg-muted">없습니다.</p>
        <div v-else class="pg-table-wrap">
          <table>
            <thead><tr><th>이름</th><th>종류</th><th>만든 시각</th><th>만료</th></tr></thead>
            <tbody>
              <tr v-for="c in children" :key="c.ri">
                <td><RouterLink class="pg-link" :to="linkOf(c)">{{ c.rn }}</RouterLink></td>
                <td>{{ tyName(c.ty) }}</td>
                <td>{{ fmtTime(c.ct) }}</td>
                <td>{{ c.et ? fmtTime(c.et) : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <button v-if="next" @click="more">더 보기</button>
      </div>

      <ChildForms v-if="!admin && (ty === 2 || ty === 3)" :parent="ri" :parent-ty="ty" :aei="aei" @created="load" />

      <div v-if="editable" class="pg-card">
        <div class="pg-row"><h3>고치기</h3><button @click="editOpen = !editOpen">{{ editOpen ? '접기' : '펼치기' }}</button></div>
        <form v-if="editOpen" class="pg-form" @submit.prevent="saveEdit">
          <template v-if="ty === 2">
            <label class="pg-field"><span>라벨 (lbl, 쉼표로)</span><input v-model="eLbl" /></label>
            <label class="pg-field"><span>수신 주소 (poa, 쉼표로)</span><input v-model="ePoa" class="mono" /></label>
            <label class="pg-check"><input v-model="eRr" type="checkbox" /> 알림을 받을 수 있음 (rr)</label>
          </template>
          <template v-if="ty === 3">
            <label class="pg-field"><span>라벨 (lbl, 쉼표로)</span><input v-model="eLbl" /></label>
            <label class="pg-field"><span>mni</span><input v-model.trim="eMni" inputmode="numeric" /></label>
            <label class="pg-field"><span>mbs</span><input v-model.trim="eMbs" inputmode="numeric" /></label>
          </template>
          <AcpRulesEditor v-if="ty === 1" v-model="ePv" title="pv — 지켜지는 리소스의 권한" placeholder="Cteam, Cmaint" empty-note="규칙이 없으면 아무도 통과하지 못합니다." />
          <div class="pg-actions"><button class="primary" type="submit" :disabled="editBusy">{{ editBusy ? '저장 중…' : '저장' }}</button></div>
        </form>
        <p v-if="editError" class="pg-err">{{ editError }}</p>
        <p v-if="editOk" class="pg-ok">{{ editOk }}</p>
      </div>

      <AcpiPanel v-if="ty === 2 || ty === 3" :ri="ri" :acpi="acpiList" :candidates="acpCandidates" :admin="admin" @changed="load" />

      <div v-if="admin && ty !== 5" class="pg-card">
        <h3>만료 늘리기</h3>
        <div class="pg-row">
          <button v-for="d in [30, 90, 365]" :key="d" :disabled="etBusy" @click="extend(d)">{{ d }}일 뒤로</button>
        </div>
        <p v-if="etError" class="pg-err">{{ etError }}</p>
        <p v-if="etOk" class="pg-ok">{{ etOk }}</p>
      </div>

      <div class="pg-card danger">
        <h3>지우기</h3>
        <template v-if="!delOpen">
          <button class="danger" @click="delOpen = true">{{ ty === 2 ? 'AE 지우기' : '이 리소스 지우기' }}</button>
        </template>
        <template v-else>
          <p v-if="ty === 2">
            이 AE 와 그 아래의 모든 리소스가 지워집니다. <strong>기기가 다시 등록해야 합니다.</strong> {{ undoText }}
            계속하려면 aei <code class="mono">{{ aei }}</code> 를 다시 입력하세요.
          </p>
          <p v-else>이 리소스와 그 아래의 모든 리소스가 지워집니다. {{ undoText }}</p>
          <div class="pg-row">
            <input v-if="ty === 2" v-model.trim="delAei" class="mono" placeholder="aei 다시 입력" />
            <button class="danger" :disabled="delBusy || !delReady" @click="doDelete">{{ delBusy ? '지우는 중…' : '지우기' }}</button>
            <button :disabled="delBusy" @click="delOpen = false">그만두기</button>
          </div>
        </template>
        <p v-if="delError" class="pg-err">{{ delError }}</p>
      </div>
    </template>
  </section>
</template>
