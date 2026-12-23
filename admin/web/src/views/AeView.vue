<script setup lang="ts">
import { ref, watch } from 'vue'
import { me, errorText } from '../api'
import ResourcePanel from '../components/ResourcePanel.vue'

/**
 * AE 하나. 사용자 경로(/me/ae/:aei)는 aei 로 들어오므로 내 연결에서 리소스 경로를 찾고,
 * 관리자 경로(/ops/ae/:ri)는 경로로 바로 들어온다. 보여 주는 것은 둘 다 ResourcePanel 이다.
 */
const props = defineProps<{ admin?: boolean; aei?: string | null; ri?: string | null }>()

const resolved = ref<string | null>(props.admin ? (props.ri ?? null) : null)
const error = ref('')

async function resolve() {
  error.value = ''
  if (props.admin) {
    resolved.value = props.ri ?? null
    return
  }
  resolved.value = null
  try {
    const mine = (await me.aes()).aes.find((a) => a.aei === props.aei)
    if (!mine) error.value = '내 AE 가 아닙니다.'
    else if (!mine.exists || !mine.ri) error.value = '이 AE 는 CSE 에서 지워졌습니다. 같은 aei 로 다시 만들 수 있습니다(내 AE 화면).'
    else resolved.value = mine.ri
  } catch (e) {
    error.value = errorText(e)
  }
}
watch(() => [props.aei, props.ri, props.admin], resolve, { immediate: true })
</script>

<template>
  <ResourcePanel v-if="resolved" :admin="!!admin" :ri="resolved" />
  <p v-else-if="error" class="pg-err">{{ error }}</p>
  <p v-else class="pg-muted">불러오는 중…</p>
</template>
