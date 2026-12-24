<script setup lang="ts">
import { ref, computed } from 'vue'
import { me, admin as adminApi, AcpiWillBlockError, errorText } from '../api'
import { asRi } from '../format'

/**
 * Changes acpi (the access control policies linked to a resource). A user goes through the ownership check and confirms when some origin would be blocked.
 * For an administrator it is access recovery: detaching and attaching happen directly, without the check.
 */
const props = defineProps<{
  ri: string
  /** acpi as returned in the response (CSE-relative paths) */
  acpi: string[]
  /** ACPs that may be attached (paths) */
  candidates: string[]
  admin: boolean
}>()
const emit = defineEmits<{ changed: [] }>()

const current = computed(() => props.acpi.map(asRi))
const add = ref('')
const busy = ref(false)
const error = ref('')
const done = ref('')
const blocked = ref<AcpiWillBlockError | null>(null)
const pending = ref<string[] | null>(null)

async function apply(list: string[], confirm = false) {
  busy.value = true
  error.value = ''
  done.value = ''
  try {
    if (props.admin) await adminApi.setAcpi(props.ri, list)
    else await me.setAcpi(props.ri, list, confirm)
    blocked.value = null
    pending.value = null
    done.value = '저장했습니다.'
    add.value = ''
    emit('changed')
  } catch (e) {
    if (e instanceof AcpiWillBlockError) {
      blocked.value = e
      pending.value = list
    } else {
      error.value = errorText(e)
    }
  } finally {
    busy.value = false
  }
}

function attach() {
  const v = asRi(add.value.trim())
  if (!add.value.trim() || current.value.includes(v)) return
  void apply([...current.value, v])
}
function detach(p: string) {
  void apply(current.value.filter((x) => x !== p))
}
</script>

<template>
  <div class="pg-card">
    <h3>접근 정책(acpi)</h3>
    <p class="pg-banner">
      이 리소스를 읽는 다른 앱이 있으면 그 Origin 을 acor 에 넣어야 계속 읽습니다.
      <template v-if="admin">관리자 복구에서는 점검 없이 바로 바뀝니다.</template>
    </p>
    <p v-if="!current.length" class="pg-muted">붙은 ACP 가 없습니다 — 기본 정책이 적용됩니다.</p>
    <ul v-else class="list">
      <li v-for="p in current" :key="p" class="pg-row">
        <code class="mono">{{ p }}</code>
        <button class="danger" :disabled="busy" @click="detach(p)">떼기</button>
      </li>
    </ul>
    <div class="pg-row">
      <input v-model.trim="add" class="mono" list="acpi-candidates" placeholder="/Mobius/내AE/acp1" :disabled="busy" />
      <datalist id="acpi-candidates"><option v-for="c in candidates" :key="c" :value="c" /></datalist>
      <button :disabled="busy || !add" @click="attach">붙이기</button>
    </div>
    <p v-if="error" class="pg-err">{{ error }}</p>
    <p v-if="done" class="pg-ok">{{ done }}</p>
    <div v-if="blocked" class="pg-card danger">
      <strong>이 ACP 를 붙이면 막히는 원본이 있습니다.</strong>
      <ul>
        <li v-for="b in blocked.blocked" :key="b.origin">
          <code class="mono">{{ b.origin }}</code><template v-if="b.self"> (이 AE 자신)</template>
          — 리소스 {{ b.n }}건, 막히는 동작 {{ b.ops.join(', ') }}
        </li>
      </ul>
      <p v-if="blocked.unchecked" class="pg-muted">너무 많아 점검하지 못한 원본이 {{ blocked.unchecked }}개 더 있습니다.</p>
      <div class="pg-actions">
        <button class="danger" :disabled="busy" @click="pending && apply(pending, true)">그래도 붙이기</button>
        <button :disabled="busy" @click="blocked = null; pending = null">그만두기</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.list { list-style: none; padding: 0; margin: 0.4rem 0 0.8rem; display: grid; gap: 0.4rem; }
input { min-width: 22rem; }
</style>
