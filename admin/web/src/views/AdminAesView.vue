<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { admin, errorText, fmtTime } from '../api'
import { riParam } from '../router'
import type { AdminAe, AdminUser } from '../types'

const aes = ref<AdminAe[]>([])
const total = ref(0)
const next = ref<string | null>(null)
const users = ref<AdminUser[]>([])
const loading = ref(false)
const error = ref('')

const q = ref('')
const linked = ref('')
const expired = ref('')
const sort = ref('ct')

async function load(append = false) {
  loading.value = true
  error.value = ''
  try {
    const p = await admin.aes({ q: q.value.trim(), linked: linked.value, expired: expired.value, sort: sort.value, cursor: append ? next.value : null })
    aes.value = append ? aes.value.concat(p.aes) : p.aes
    total.value = p.total
    next.value = p.next
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
onMounted(async () => {
  try { users.value = (await admin.users()).users } catch (e) { error.value = errorText(e) }
  await load()
})

// Change the owner
const rowError = ref('')
async function setOwner(a: AdminAe, v: string) {
  rowError.value = ''
  try {
    await admin.setOwner(a.aei, v === '' ? null : Number(v))
    await load()
  } catch (e) {
    rowError.value = `${a.aei}: ${errorText(e)}`
    await load()
  }
}

// Create an AE
const cAei = ref('')
const cRn = ref('')
const cApi = ref('')
const cRr = ref(true)
const cOwner = ref('')
const cBusy = ref(false)
const cError = ref('')
const cOk = ref('')
async function create() {
  cBusy.value = true
  cError.value = ''
  cOk.value = ''
  try {
    const r = await admin.createAe({ aei: cAei.value, rn: cRn.value, api: cApi.value, rr: cRr.value, owner: cOwner.value ? Number(cOwner.value) : null })
    cOk.value = `AE 를 만들었습니다. aei 는 ${r.aei} 입니다.`
    cAei.value = ''; cRn.value = ''; cApi.value = ''
    await load()
  } catch (e) {
    cError.value = errorText(e)
  } finally {
    cBusy.value = false
  }
}
</script>

<template>
  <section>
    <div class="pg-head"><h2>AE 관리</h2><span class="pg-muted">{{ total.toLocaleString() }}개</span></div>
    <form class="pg-row filters" @submit.prevent="load()">
      <input v-model.trim="q" placeholder="aei · 이름 앞부분, 라벨, 소유자" />
      <select v-model="linked"><option value="">연결 전체</option><option value="yes">연결됨</option><option value="no">연결 안 됨</option></select>
      <select v-model="expired"><option value="">만료 전체</option><option value="yes">만료됨만</option></select>
      <select v-model="sort"><option value="ct">만든 순</option><option value="lt">고친 순</option></select>
      <button class="primary" type="submit" :disabled="loading">찾기</button>
    </form>
    <p v-if="error" class="pg-err">{{ error }}</p>
    <p v-if="rowError" class="pg-err">{{ rowError }}</p>

    <div class="pg-card">
      <p v-if="!loading && !aes.length" class="pg-muted">없습니다.</p>
      <div v-else class="pg-table-wrap">
        <table>
          <thead><tr><th>이름</th><th>aei</th><th>소유자</th><th>만든 시각</th><th>만료</th></tr></thead>
          <tbody>
            <tr v-for="a in aes" :key="a.ri">
              <td><RouterLink class="pg-link" :to="{ name: 'ops-ae', params: { ri: riParam(a.ri) } }">{{ a.rn }}</RouterLink></td>
              <td class="mono">{{ a.aei }}</td>
              <td>
                <select :value="a.ownerAid ?? ''" @change="setOwner(a, ($event.target as HTMLSelectElement).value)">
                  <option value="">(없음)</option>
                  <option v-for="u in users" :key="u.aid" :value="u.aid">{{ u.login }}</option>
                </select>
              </td>
              <td>{{ fmtTime(a.ct) }}</td>
              <td><span v-if="a.expired" class="pg-pill bad">만료됨</span><template v-else>{{ a.et ? fmtTime(a.et) : '—' }}</template></td>
            </tr>
          </tbody>
        </table>
      </div>
      <button v-if="next" :disabled="loading" @click="load(true)">더 보기</button>
    </div>

    <div class="pg-card">
      <h3>AE 만들기</h3>
      <p class="pg-muted">Origin 은 입력한 aei 이고, 비우면 CSE 가 정합니다(관리자 Origin 이 아닙니다).</p>
      <form class="pg-form" @submit.prevent="create">
        <label class="pg-field"><span>이름 (rn)</span><input v-model.trim="cRn" class="mono" /></label>
        <label class="pg-field"><span>앱 ID (api)</span><input v-model.trim="cApi" class="mono" /></label>
        <label class="pg-field"><span>aei (선택)</span><input v-model.trim="cAei" class="mono" /></label>
        <label class="pg-field"><span>소유자 (선택)</span>
          <select v-model="cOwner"><option value="">(없음)</option><option v-for="u in users" :key="u.aid" :value="u.aid">{{ u.login }}</option></select>
        </label>
        <label class="pg-check"><input v-model="cRr" type="checkbox" /> 알림을 받을 수 있음 (rr)</label>
        <div class="pg-actions"><button class="primary" type="submit" :disabled="cBusy || !cRn || !cApi">{{ cBusy ? '만드는 중…' : '만들기' }}</button></div>
      </form>
      <p v-if="cError" class="pg-err">{{ cError }}</p>
      <p v-if="cOk" class="pg-ok">{{ cOk }}</p>
    </div>
  </section>
</template>

<style scoped>
.filters { margin-bottom: 0.8rem; }
select { font: inherit; padding: 0.4rem 0.6rem; border: 1px solid var(--border); border-radius: 7px; background: var(--bg); color: var(--text); }
</style>
