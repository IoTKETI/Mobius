<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { login, signupOpen, errorText } from '../api'
import { apply, refresh, state } from '../session'

const router = useRouter()
const id = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)
const canSignup = ref(false)

onMounted(async () => {
  try {
    canSignup.value = await signupOpen()
  } catch {
    canSignup.value = false // hide the link when it cannot be checked
  }
})

async function submit() {
  error.value = ''
  busy.value = true
  try {
    apply(await login(id.value, password.value))
    password.value = ''
    await refresh()
    await router.push(state.mustChange ? { name: 'account' } : '/')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="auth-wrap">
    <form class="auth-card" @submit.prevent="submit">
      <h1>Mobius 콘솔</h1>
      <p class="pg-muted">내 AE 와 리소스를 보고 관리합니다.</p>
      <label class="pg-field"><span>아이디</span><input v-model.trim="id" autocomplete="username" autofocus /></label>
      <label class="pg-field"><span>비밀번호</span><input v-model="password" type="password" autocomplete="current-password" /></label>
      <button class="primary" type="submit" :disabled="busy || !id || !password">{{ busy ? '확인 중…' : '로그인' }}</button>
      <p v-if="error" class="pg-err">{{ error }}</p>
      <p v-if="canSignup" class="pg-muted">계정이 없으면 <RouterLink class="pg-link" :to="{ name: 'signup' }">가입하기</RouterLink></p>
    </form>
  </div>
</template>
