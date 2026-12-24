<script setup lang="ts">
import { ref, watch } from 'vue'
import { me, errorText } from '../api'
import ResourcePanel from '../components/ResourcePanel.vue'

/**
 * One AE. The user route (/me/ae/:aei) arrives with an aei, so the resource path is looked up in the user's links;
 * the admin route (/ops/ae/:ri) arrives with the path directly. Both show a ResourcePanel.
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
