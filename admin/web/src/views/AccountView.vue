<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { changeCredentials, errorText, ApiError } from '../api'
import { apply, refresh, state } from '../session'

/**
 * Credential change. The default administrator (admin/admin) and accounts whose password an administrator reset must change it here before any other screen opens.
 * On success the server ends every other session of this account and gives a new session to this request only.
 */
const router = useRouter()
const current = ref('')
const newLogin = ref(state.login)
const password = ref('')
const again = ref('')
const error = ref('')
const busy = ref(false)
const ready = computed(() => current.value !== '' && password.value.length >= 8 && password.value === again.value && newLogin.value !== '')

async function submit() {
  error.value = ''
  busy.value = true
  try {
    apply(await changeCredentials(current.value, password.value, newLogin.value !== state.login ? newLogin.value : undefined))
    await refresh()
    await router.push('/')
  } catch (e) {
    // On this screen BAD_CREDENTIALS means the current password is wrong
    error.value = e instanceof ApiError && e.code === 'BAD_CREDENTIALS' ? '현재 비밀번호가 맞지 않습니다.' : errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <component :is="state.mustChange ? 'div' : 'section'" :class="{ 'auth-wrap': state.mustChange }">
    <form :class="state.mustChange ? 'auth-card' : 'pg-form'" @submit.prevent="submit">
      <h1 v-if="state.mustChange">아이디·비밀번호 바꾸기</h1>
      <div v-else class="pg-head"><h2>계정</h2></div>
      <p v-if="state.mustChange" class="pg-banner">먼저 아이디와 비밀번호를 바꿔야 다른 화면을 쓸 수 있습니다.</p>
      <label class="pg-field"><span>현재 비밀번호</span><input v-model="current" type="password" autocomplete="current-password" /></label>
      <label class="pg-field"><span>아이디</span><input v-model.trim="newLogin" autocomplete="username" /></label>
      <label class="pg-field"><span>새 비밀번호 (8자 이상)</span><input v-model="password" type="password" autocomplete="new-password" /></label>
      <label class="pg-field"><span>새 비밀번호 확인</span><input v-model="again" type="password" autocomplete="new-password" /></label>
      <p v-if="again && password !== again" class="pg-err pg-small">비밀번호가 서로 다릅니다.</p>
      <button class="primary" type="submit" :disabled="busy || !ready">{{ busy ? '바꾸는 중…' : '바꾸기' }}</button>
      <p v-if="error" class="pg-err">{{ error }}</p>
    </form>
  </component>
</template>
