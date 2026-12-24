<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { me, ApiError, errorText, fmtTime } from '../api'
import type { MyAes } from '../types'

const data = ref<MyAes | null>(null)
const loading = ref(true)
const error = ref('')

async function load() {
  error.value = ''
  try {
    data.value = await me.aes()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
onMounted(load)

// Create an AE
const cAei = ref('')
const cRn = ref('')
const cApi = ref('')
const cRr = ref(true)
const cBusy = ref(false)
const cError = ref('')
const cOk = ref('')
const cLinked = ref(false)

async function create() {
  cBusy.value = true
  cError.value = ''
  cOk.value = ''
  cLinked.value = false
  try {
    const r = await me.createAe({ aei: cAei.value, rn: cRn.value, api: cApi.value, rr: cRr.value })
    cOk.value = `AE 를 만들었습니다. aei 는 ${r.aei} 입니다.`
    cAei.value = ''; cRn.value = ''; cApi.value = ''
    await load()
  } catch (e) {
    cError.value = errorText(e)
    cLinked.value = e instanceof ApiError && e.code === 'LINKED_ELSEWHERE'
  } finally {
    cBusy.value = false
  }
}

// Link request
const lAei = ref('')
const lMemo = ref('')
const lBusy = ref(false)
const lError = ref('')
const lOk = ref('')

function askLink() {
  lAei.value = cAei.value
  cLinked.value = false
}
async function link() {
  lBusy.value = true
  lError.value = ''
  lOk.value = ''
  try {
    await me.linkRequest(lAei.value, lMemo.value)
    lOk.value = '요청을 보냈습니다. 관리자가 승인하면 내 AE 에 나타납니다.'
    lAei.value = ''; lMemo.value = ''
    await load()
  } catch (e) {
    lError.value = errorText(e)
  } finally {
    lBusy.value = false
  }
}

/** lbl in the list columns arrives as a JSON string ('[]', '["a"]') */
function labelText(v: string | null): string {
  if (!v) return ''
  try {
    const a = JSON.parse(v)
    return Array.isArray(a) ? a.join(', ') : String(v)
  } catch {
    return v
  }
}

const STATUS: Record<string, string> = { pending: '승인 대기', rejected: '거절됨' }
</script>

<template>
  <section>
    <div class="pg-head">
      <h2>내 AE</h2>
      <span v-if="data" class="pg-muted">{{ data.used }} / {{ data.quota }} 사용</span>
    </div>
    <p v-if="loading" class="pg-muted">불러오는 중…</p>
    <p v-if="error" class="pg-err">{{ error }}</p>

    <div v-if="data" class="pg-card">
      <p v-if="!data.aes.length" class="pg-muted">연결된 AE 가 없습니다. 아래에서 만들거나 기존 AE 의 연결을 요청하세요.</p>
      <div v-else class="pg-table-wrap">
        <table>
          <thead><tr><th>이름</th><th>aei</th><th>라벨</th><th>만든 시각</th><th /></tr></thead>
          <tbody>
            <tr v-for="a in data.aes" :key="a.aei">
              <template v-if="a.exists">
                <td><RouterLink class="pg-link" :to="{ name: 'me-ae', params: { aei: a.aei } }">{{ a.rn }}</RouterLink></td>
                <td class="mono">{{ a.aei }}</td>
                <td>{{ labelText(a.lbl) }}</td>
                <td>{{ a.ct ? fmtTime(a.ct) : '—' }}</td>
                <td><RouterLink class="pg-link" :to="{ name: 'me-guide', params: { aei: a.aei } }">기기 연동 안내</RouterLink></td>
              </template>
              <template v-else>
                <td><span class="pg-pill warn">CSE 에서 지워짐</span></td>
                <td class="mono">{{ a.aei }}</td>
                <td colspan="2" class="pg-muted">같은 aei 로 다시 만들 수 있습니다.</td>
                <td><button @click="cAei = a.aei">이 aei 로 만들기</button></td>
              </template>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="data && data.requests.length" class="pg-card">
      <h3>내 연결 요청</h3>
      <ul>
        <li v-for="r in data.requests" :key="r.rid"><code class="mono">{{ r.aei }}</code> — {{ STATUS[r.status] ?? r.status }} ({{ fmtTime(r.requested_at) }})</li>
      </ul>
    </div>

    <div class="pg-card">
      <h3>AE 만들기</h3>
      <form class="pg-form" @submit.prevent="create">
        <label class="pg-field"><span>이름 (rn)</span><input v-model.trim="cRn" class="mono" placeholder="영문·숫자·_·- 64자 이하" /></label>
        <label class="pg-field"><span>앱 ID (api)</span><input v-model.trim="cApi" class="mono" placeholder="Nmyapp" /></label>
        <label class="pg-field"><span>aei (비우면 Mobius 가 정합니다)</span><input v-model.trim="cAei" class="mono" placeholder="C로 시작하는 기기 ID 등" /></label>
        <label class="pg-check"><input v-model="cRr" type="checkbox" /> 알림을 받을 수 있음 (rr)</label>
        <div class="pg-actions"><button class="primary" type="submit" :disabled="cBusy || !cRn || !cApi">{{ cBusy ? '만드는 중…' : '만들기' }}</button></div>
      </form>
      <p v-if="cError" class="pg-err">{{ cError }}</p>
      <p v-if="cLinked" class="pg-muted"><button @click="askLink">이 aei 로 연결 요청하기</button></p>
      <p v-if="cOk" class="pg-ok">{{ cOk }}</p>
    </div>

    <div class="pg-card">
      <h3>이미 있는 AE 연결 요청</h3>
      <p class="pg-muted">다른 곳에서 이미 만든 AE(기기가 등록한 것 등)를 내 계정에 연결해 달라고 관리자에게 요청합니다.</p>
      <form class="pg-form" @submit.prevent="link">
        <label class="pg-field"><span>aei</span><input v-model.trim="lAei" class="mono" /></label>
        <label class="pg-field"><span>메모 (선택)</span><input v-model="lMemo" /></label>
        <div class="pg-actions"><button class="primary" type="submit" :disabled="lBusy || !lAei">{{ lBusy ? '보내는 중…' : '요청 보내기' }}</button></div>
      </form>
      <p v-if="lError" class="pg-err">{{ lError }}</p>
      <p v-if="lOk" class="pg-ok">{{ lOk }}</p>
    </div>
  </section>
</template>
