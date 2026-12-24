<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { me, errorText } from '../api'
import { encodePath } from '../format'
import type { DeviceGuide } from '../types'

/**
 * How a device connects to Mobius as this AE. base comes from the configuration (adminCsePublicUrl), so it is shown as text only
 * and not made into a link: a hand-edited value must not become an address that opens on click.
 */
const props = defineProps<{ aei: string | null }>()
const guide = ref<DeviceGuide | null>(null)
const error = ref('')

async function load() {
  guide.value = null
  error.value = ''
  if (!props.aei) return
  try {
    guide.value = await me.guide(props.aei)
  } catch (e) {
    error.value = errorText(e)
  }
}
watch(() => props.aei, load, { immediate: true })

const example = computed(() => (guide.value ? (guide.value.base ?? '<Mobius 주소>') + encodePath(guide.value.path) : ''))
</script>

<template>
  <section>
    <p class="pg-muted"><RouterLink class="pg-link" :to="{ name: 'me-aes' }">← 내 AE</RouterLink></p>
    <div class="pg-head"><h2>기기 연동 안내</h2></div>
    <p v-if="error" class="pg-err">{{ error }}</p>
    <template v-if="guide">
      <div class="pg-card">
        <h3>접속 값</h3>
        <table class="pg-kv">
          <tbody>
            <tr><th>Mobius 주소</th><td class="mono">{{ guide.base ?? '(설정되지 않음)' }}</td></tr>
            <tr><th>AE 경로</th><td class="mono">{{ guide.path }}</td></tr>
            <tr><th>Origin (X-M2M-Origin)</th><td class="mono">{{ guide.origin }}</td></tr>
          </tbody>
        </table>
        <p v-if="!guide.base" class="pg-banner">
          기기가 붙을 Mobius 주소가 아직 설정되지 않았습니다. 관리자가 서버에서
          <code class="mono">npm run conf -- set adminCsePublicUrl &lt;주소&gt;</code> 로 정해야 합니다.
        </p>
      </div>
      <div class="pg-card">
        <h3>요청 예</h3>
        <p class="pg-muted">기기는 아래 경로에 <code class="mono">X-M2M-Origin: {{ guide.origin }}</code> 헤더를 달아 요청합니다. 경로의 각 조각은 퍼센트 인코딩한 모양입니다.</p>
        <pre class="mono">GET {{ example }}
X-M2M-Origin: {{ guide.origin }}
X-M2M-RI: req1
X-M2M-RVI: 3
Accept: application/json</pre>
      </div>
    </template>
  </section>
</template>

<style scoped>
pre { background: var(--panel-alt); border: 1px solid var(--border-soft); border-radius: 8px; padding: 0.8rem 1rem; overflow-x: auto; margin: 0; }
</style>
