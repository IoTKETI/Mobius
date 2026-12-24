<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { RouterLink } from 'vue-router'
import { me, admin as adminApi, errorText, fmtTime } from '../api'
import { riParam } from '../router'
import type { CinRow } from '../types'

/** The cin of a container, newest first. A user can also create a new cin (sent with the Origin of the owning AE). */
const props = defineProps<{ admin?: boolean; ri: string | null }>()
const api = computed(() => (props.admin ? adminApi : me))

const rows = ref<CinRow[]>([])
const next = ref<string | null>(null)
const disabled = ref(false)
const loading = ref(false)
const error = ref('')

async function load() {
  if (!props.ri) return
  loading.value = true
  error.value = ''
  rows.value = []
  next.value = null
  disabled.value = false
  try {
    const r = await api.value.cin(props.ri)
    rows.value = r.rows
    next.value = r.next ?? null
    disabled.value = !!r.disabled
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
async function more() {
  if (!props.ri || !next.value) return
  try {
    const r = await api.value.cin(props.ri, next.value)
    rows.value = rows.value.concat(r.rows)
    next.value = r.next ?? null
  } catch (e) {
    error.value = errorText(e)
  }
}
watch(() => [props.ri, props.admin], load, { immediate: true })

const con = ref('')
const busy = ref(false)
const createError = ref('')
async function add() {
  if (!props.ri) return
  busy.value = true
  createError.value = ''
  try {
    await me.create(props.ri, 4, { con: con.value })
    con.value = ''
    await load()
  } catch (e) {
    createError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section v-if="ri">
    <p class="pg-muted"><RouterLink class="pg-link" :to="{ name: admin ? 'ops-r' : 'me-r', params: { ri: riParam(ri) } }">← 컨테이너로</RouterLink></p>
    <div class="pg-head"><h2>cin</h2><code class="mono">{{ ri }}</code></div>
    <p v-if="loading" class="pg-muted">불러오는 중…</p>
    <p v-if="error" class="pg-err">{{ error }}</p>
    <p v-if="disabled" class="pg-banner">이 컨테이너는 cin 조회를 막아 두었습니다(disr).</p>

    <div v-if="!admin && !disabled" class="pg-card">
      <h3>새 cin</h3>
      <form class="pg-row" @submit.prevent="add">
        <input v-model="con" class="mono" placeholder="내용 (con)" />
        <button class="primary" type="submit" :disabled="busy || con === ''">{{ busy ? '보내는 중…' : '올리기' }}</button>
      </form>
      <p v-if="createError" class="pg-err">{{ createError }}</p>
    </div>

    <div class="pg-card">
      <p v-if="!loading && !rows.length && !disabled" class="pg-muted">보이는 cin 이 없습니다.</p>
      <div v-else-if="rows.length" class="pg-table-wrap">
        <table>
          <thead><tr><th>이름</th><th>만든 시각</th><th>크기(바이트)</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.ri">
              <td><RouterLink class="pg-link" :to="{ name: admin ? 'ops-r' : 'me-r', params: { ri: riParam(r.ri) } }">{{ r.rn }}</RouterLink></td>
              <td>{{ fmtTime(r.ct) }}</td>
              <td>{{ r.cs ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <button v-if="next" @click="more">더 보기</button>
    </div>
  </section>
</template>
