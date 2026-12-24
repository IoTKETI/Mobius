<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { admin, errorText, fmtTime } from '../api'
import { state } from '../session'
import type { AdminUser } from '../types'

const users = ref<AdminUser[]>([])
const loading = ref(true)
const error = ref('')
const ok = ref('')

async function load() {
  try {
    users.value = (await admin.users()).users
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function run(label: string, fn: () => Promise<unknown>) {
  error.value = ''
  ok.value = ''
  try {
    await fn()
    ok.value = label
  } catch (e) {
    error.value = errorText(e)
  }
  await load()
}

// Input expanded per row: password reset, quota, delete confirmation
const open = ref<{ aid: number; what: 'password' | 'quota' | 'delete' } | null>(null)
const value = ref('')
function show(u: AdminUser, what: 'password' | 'quota' | 'delete') {
  open.value = open.value && open.value.aid === u.aid && open.value.what === what ? null : { aid: u.aid, what }
  value.value = what === 'quota' ? String(u.aeQuota) : ''
}
async function submit(u: AdminUser) {
  const what = open.value?.what
  if (what === 'password') await run(`${u.login} 의 비밀번호를 다시 정했습니다(다음 로그인에서 바꿔야 합니다).`, () => admin.resetPassword(u.aid, value.value))
  else if (what === 'quota') await run(`${u.login} 의 AE 상한을 ${value.value} 로 바꿨습니다.`, () => admin.setQuota(u.aid, Number(value.value)))
  else if (what === 'delete') await run(`${u.login} 계정을 지웠습니다.`, () => admin.removeUser(u.aid))
  if (!error.value) open.value = null
}
</script>

<template>
  <section>
    <div class="pg-head"><h2>사용자</h2></div>
    <p v-if="loading" class="pg-muted">불러오는 중…</p>
    <p v-if="error" class="pg-err">{{ error }}</p>
    <p v-if="ok" class="pg-ok">{{ ok }}</p>
    <div class="pg-card">
      <div class="pg-table-wrap">
        <table>
          <thead><tr><th>아이디</th><th>역할</th><th>상태</th><th>AE</th><th>마지막 로그인</th><th /></tr></thead>
          <tbody>
            <template v-for="u in users" :key="u.aid">
              <tr>
                <td>{{ u.login }} <span v-if="u.login === state.login" class="pg-pill">나</span> <span v-if="u.mustChange" class="pg-pill warn">변경 대기</span></td>
                <td>
                  <select :value="u.role" @change="run(`${u.login} 의 역할을 바꿨습니다.`, () => admin.setRole(u.aid, ($event.target as HTMLSelectElement).value as 'user' | 'admin'))">
                    <option value="user">user</option><option value="admin">admin</option>
                  </select>
                </td>
                <td>
                  <span class="pg-pill" :class="u.status === 'active' ? 'ok' : 'bad'">{{ u.status === 'active' ? '활성' : '정지' }}</span>
                </td>
                <td>{{ u.aeCount }} / {{ u.aeQuota }}</td>
                <td>{{ u.last_login ? fmtTime(u.last_login) : '—' }}</td>
                <td class="pg-row">
                  <button @click="run(u.status === 'active' ? `${u.login} 을(를) 정지했습니다.` : `${u.login} 의 정지를 풀었습니다.`, () => admin.setStatus(u.aid, u.status === 'active' ? 'suspended' : 'active'))">{{ u.status === 'active' ? '정지' : '정지 풀기' }}</button>
                  <button @click="show(u, 'password')">비밀번호 재설정</button>
                  <button @click="show(u, 'quota')">AE 상한</button>
                  <button class="danger" @click="show(u, 'delete')">삭제</button>
                </td>
              </tr>
              <tr v-if="open && open.aid === u.aid">
                <td colspan="6">
                  <form class="pg-row" @submit.prevent="submit(u)">
                    <template v-if="open.what === 'password'"><input v-model="value" type="password" placeholder="새 비밀번호 (8자 이상)" autocomplete="new-password" /><button class="primary" type="submit" :disabled="value.length < 8">재설정</button></template>
                    <template v-else-if="open.what === 'quota'"><input v-model="value" inputmode="numeric" placeholder="AE 상한" /><button class="primary" type="submit" :disabled="!/^\d+$/.test(value)">바꾸기</button></template>
                    <template v-else>
                      <span>계정과 연결·대기 요청이 지워집니다(AE 자체는 남습니다). 계속하려면 아이디 <code class="mono">{{ u.login }}</code> 를 입력하세요.</span>
                      <input v-model.trim="value" class="mono" /><button class="danger" type="submit" :disabled="value !== u.login">삭제</button>
                    </template>
                  </form>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

<style scoped>
select { font: inherit; padding: 0.35rem 0.5rem; border: 1px solid var(--border); border-radius: 7px; background: var(--bg); color: var(--text); }
</style>
