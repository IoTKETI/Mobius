<script setup lang="ts">
import ResourcePanel from '../components/ResourcePanel.vue'

/** AE 가 아닌 리소스(컨테이너 · 구독 · ACP · cin …) 한 건. 사용자·관리자가 같이 쓴다. */
defineProps<{ admin?: boolean; ri: string | null }>()
</script>

<template>
  <ResourcePanel v-if="ri" :admin="!!admin" :ri="ri" />
</template>
