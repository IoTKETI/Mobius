<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { signup, errorText } from '../api'
import { apply, refresh } from '../session'

const router = useRouter()
const id = ref('')
const password = ref('')
const again = ref('')
const error = ref('')
const busy = ref(false)
const ready = computed(() => id.value !== '' && password.value.length >= 8 && password.value === again.value)

async function submit() {
  error.value = ''
  busy.value = true
  try {
    apply(await signup(id.value, password.value))
    await refresh()
    await router.push('/')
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
      <h1>가입</h1>
      <label class="pg-field"><span>아이디 (영소문자·숫자·_.- 3~32자)</span><input v-model.trim="id" autocomplete="username" autofocus /></label>
      <label class="pg-field"><span>비밀번호 (8자 이상)</span><input v-model="password" type="password" autocomplete="new-password" /></label>
      <label class="pg-field"><span>비밀번호 확인</span><input v-model="again" type="password" autocomplete="new-password" /></label>
      <p v-if="again && password !== again" class="pg-err pg-small">비밀번호가 서로 다릅니다.</p>
      <button class="primary" type="submit" :disabled="busy || !ready">{{ busy ? '가입 중…' : '가입' }}</button>
      <p v-if="error" class="pg-err">{{ error }}</p>
      <p class="pg-muted"><RouterLink class="pg-link" :to="{ name: 'login' }">로그인으로</RouterLink></p>
    </form>
  </div>
</template>
