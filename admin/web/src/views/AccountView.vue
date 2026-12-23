<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { changeCredentials, errorText, ApiError } from '../api'
import { apply, refresh, state } from '../session'

/**
 * 자격 변경. 기본 관리자(admin/admin)와 관리자가 비밀번호를 재설정한 계정은 먼저 여기서 바꿔야 다른 화면에 들어간다.
 * 성공하면 서버가 이 계정의 다른 세션을 모두 끊고 이 요청에만 새 세션을 준다.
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
    // 이 화면의 BAD_CREDENTIALS 는 현재 비밀번호가 틀린 것이다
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
