<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { admin, errorText, fmtTime } from '../api'
import type { ConsoleLogEntry } from '../types'

const rows = ref<ConsoleLogEntry[]>([])
const next = ref<number | null>(null)
const loading = ref(true)
const error = ref('')

async function load(append = false) {
  loading.value = true
  try {
    const p = await admin.log(append ? next.value : null)
    rows.value = append ? rows.value.concat(p.entries) : p.entries
    next.value = p.next
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
onMounted(() => load())
</script>

<template>
  <section>
    <div class="pg-head"><h2>콘솔 기록</h2><span class="pg-muted">최신부터</span></div>
    <p v-if="error" class="pg-err">{{ error }}</p>
    <div class="pg-card">
      <p v-if="!loading && !rows.length" class="pg-muted">기록이 없습니다.</p>
      <div v-else class="pg-table-wrap">
        <table>
          <thead><tr><th>시각</th><th>계정</th><th>동작</th><th>대상</th><th>결과</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.lid">
              <td>{{ fmtTime(r.at) }}</td>
              <td>{{ r.login }} <span class="pg-muted">({{ r.role }})</span></td>
              <td class="mono">{{ r.action }}</td>
              <td class="mono">{{ r.target }}</td>
              <td><span class="pg-pill" :class="r.result === 'ok' ? 'ok' : 'warn'">{{ r.result }}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <button v-if="next" :disabled="loading" @click="load(true)">더 보기</button>
    </div>
  </section>
</template>
