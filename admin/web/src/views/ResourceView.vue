<script setup lang="ts">
import ResourcePanel from '../components/ResourcePanel.vue'

/** One resource that is not an AE (container, subscription, ACP, cin ...). Shared by the user and admin screens. */
defineProps<{ admin?: boolean; ri: string | null }>()
</script>

<template>
  <ResourcePanel v-if="ri" :admin="!!admin" :ri="ri" />
</template>
