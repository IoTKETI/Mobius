<script setup lang="ts">
defineProps<{ attrs: Record<string, unknown> }>()

function show(v: unknown): string {
  return typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)
}
</script>

<template>
  <div class="pg-table-wrap">
    <table class="pg-kv">
      <tbody>
        <tr v-for="(v, k) in attrs" :key="k">
          <th>{{ k }}</th>
          <td class="mono">{{ show(v) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
