<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { admin, errorText, fmtTime } from '../api'
import type { LinkRequestGroup } from '../types'

const groups = ref<LinkRequestGroup[]>([])
const loading = ref(true)
const error = ref('')
const busy = ref(0)

async function load() {
  try {
    groups.value = await admin.linkRequests()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function decide(rid: number, approve: boolean) {
  busy.value = rid
  error.value = ''
  try {
    if (approve) await admin.approve(rid)
    else await admin.reject(rid)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = 0
    await load()
  }
}
</script>

<template>
  <section>
    <div class="pg-head"><h2>연결 요청</h2></div>
    <p class="pg-muted">같은 aei 를 둘 이상이 요청했으면 한 묶음에 함께 보입니다. 하나를 승인하면 나머지는 거절됩니다.</p>
    <p v-if="loading" class="pg-muted">불러오는 중…</p>
    <p v-if="error" class="pg-err">{{ error }}</p>
    <p v-if="!loading && !groups.length" class="pg-muted">대기 중인 요청이 없습니다.</p>
    <div v-for="g in groups" :key="g.aei" class="pg-card">
      <h3><code class="mono">{{ g.aei }}</code> <span v-if="g.ae" class="pg-muted">· {{ g.ae.rn }}</span><span v-else class="pg-pill warn">CSE 에 없음</span></h3>
      <div class="pg-table-wrap">
        <table>
          <thead><tr><th>요청자</th><th>메모</th><th>요청 시각</th><th /></tr></thead>
          <tbody>
            <tr v-for="r in g.requests" :key="r.rid">
              <td>{{ r.login }}</td>
              <td>{{ r.memo ?? '' }}</td>
              <td>{{ fmtTime(r.requested_at) }}</td>
              <td class="pg-row">
                <button class="primary" :disabled="busy === r.rid" @click="decide(r.rid, true)">승인</button>
                <button class="danger" :disabled="busy === r.rid" @click="decide(r.rid, false)">거절</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>
