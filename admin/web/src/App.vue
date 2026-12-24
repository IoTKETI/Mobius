<script setup lang="ts">
import { computed, provide, watch } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import { logout } from './api'
import { GROUPS, NAV, USER_NAV } from './router'
import { state, signedIn, clear, backend, write, acpCfg } from './session'

const route = useRoute()
const router = useRouter()

// The frame (navigation) is shown only when signed in and the credential change is done. The login, signup and credential-change screens are centred without the frame.
const framed = computed(() => signedIn() && !state.mustChange && route.meta.public !== true)
const isAdmin = computed(() => state.role === 'admin')
const target = computed(() => write.value.target)
// Only the existing admin screens receive write and acp (so they do not leak as attributes into screens that do not declare them)
const legacyProps = computed(() => (route.meta.legacy === true ? { write: write.value, acp: acpCfg.value } : {}))

async function doLogout() {
  await logout()
  clear()
  await router.push({ name: 'login' })
}

// When another request got a 401 and the session was cleared, go to login
watch(
  () => state.login,
  (v) => {
    if (v === '' && state.loaded && route.meta.public !== true) void router.push({ name: 'login' })
  },
)

provide('write', write)
provide('acpCfg', acpCfg)

const GROUP_OF_ROUTE: Record<string, string> = { 'ops-ae': 'ops-aes', 'ops-r': 'ops-aes', 'ops-cin': 'ops-aes' }
const USER_GROUP_OF_ROUTE: Record<string, string> = { 'me-ae': 'me-aes', 'me-r': 'me-aes', 'me-cin': 'me-aes', 'me-guide': 'me-aes' }
function on(name: string): boolean {
  const cur = String(route.name ?? '')
  return (
    cur === name ||
    cur.startsWith(name + '-') ||
    GROUP_OF_ROUTE[cur] === name ||
    USER_GROUP_OF_ROUTE[cur] === name ||
    (name === 'judge-acp-list' && ['judge-acp-edit', 'judge-acp-create', 'judge-acp-attach'].includes(cur))
  )
}
</script>

<template>
  <!--
    Keep a single RouterView in the same place whether or not the frame is shown: if its place changes, the current screen remounts and
    sends requests again without a session right after a logout or a 401.
  -->
  <div :class="{ frame: framed }">
      <aside v-if="framed">
        <div class="brand">
          <strong>Mobius 콘솔</strong>
          <span v-if="isAdmin" class="muted small">{{ backend }} · {{ target ?? '조회 전용' }}</span>
          <span v-else class="muted small">{{ state.login }}</span>
        </div>
        <nav v-if="isAdmin">
          <template v-for="g in GROUPS" :key="g.id">
            <div class="group">{{ g.label }}</div>
            <RouterLink v-for="n in NAV.filter((x) => x.group === g.id)" :key="n.name" :to="{ name: n.name }" class="tab" :class="{ on: on(n.name) }">
              {{ n.label }}
            </RouterLink>
          </template>
        </nav>
        <nav v-else>
          <RouterLink v-for="n in USER_NAV" :key="n.name" :to="{ name: n.name }" class="tab" :class="{ on: on(n.name) }">{{ n.label }}</RouterLink>
        </nav>
        <div class="foot">
          <template v-if="isAdmin">
            <span v-if="!write.enabled" class="pill readonly">조회 전용</span>
            <span v-else-if="write.superuser" class="pill super" :title="`쓰기 대상 ${write.target}`">쓰기 · superuser</span>
            <span v-else class="pill write" :title="`쓰기 대상 ${write.target}`">쓰기</span>
            <RouterLink :to="{ name: 'account' }" class="tab" :class="{ on: on('account') }">계정 ({{ state.login }})</RouterLink>
          </template>
          <button @click="doLogout">로그아웃</button>
        </div>
      </aside>

      <div class="content">
        <!-- Observe mode turns denials into allows. Left on by mistake it disables ACP entirely, so it is always shown at the top of the screen. -->
        <div v-if="framed && isAdmin && acpCfg && acpCfg.observeMode === 'observe'" class="alertbar">
          <strong>ACP 관찰 모드가 켜져 있습니다</strong> —
          <strong>ACP 평가로 난 거부가 허용으로 나갑니다</strong>.
          규칙에 안 맞아 막혔을 요청이 그대로 통과하므로, 잠그기 전 하루만 켜는 설정입니다.
          (<code>acpi</code> 가 없어 기본 정책으로 막히는 것은 그대로 막힙니다.)
          <code>conf.json</code> 의 <code>acpObserveMode</code> 를 <code>'off'</code> 로 되돌린 뒤
          Mobius 를 재기동하세요.
          <em>(콘솔이 읽은 설정값 기준입니다 — 워커의 실제 상태는 콘솔이 알 수 없습니다.)</em>
        </div>

        <main :class="{ pad: framed }">
          <RouterView v-slot="{ Component }">
            <component :is="Component" v-bind="legacyProps" />
          </RouterView>
        </main>
      </div>
  </div>
</template>

<style scoped>
.login-wrap {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 1.5rem;
}
.login {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow);
  padding: 2.2rem;
  width: min(420px, 100%);
  display: grid;
  gap: 1rem;
}
.login h1 {
  margin: 0;
  font-size: 1.4rem;
  letter-spacing: -0.01em;
  color: var(--text-strong);
}
.muted { color: var(--muted); margin: 0; font-size: 0.95rem; }
.err { color: var(--danger); margin: 0; font-size: 0.95rem; }

.alertbar {
  background: var(--danger-wash);
  border-bottom: 1px solid var(--danger);
  color: var(--text);
  padding: 0.75rem 1.4rem;
  font-size: 0.95rem;
}
.alertbar strong { color: var(--danger); }
.alertbar em { font-style: normal; color: var(--muted); }

.pill {
  font-size: 0.8rem;
  padding: 0.2rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--muted);
}
.pill.readonly { border-color: var(--ok); color: var(--ok); }
.pill.write { border-color: var(--accent); color: var(--accent-strong); }
.pill.super { border-color: var(--danger); color: var(--danger); font-weight: 600; }

.frame { display: grid; grid-template-columns: 220px 1fr; min-height: 100vh; }
aside {
  background: var(--panel);
  border-right: 1px solid var(--border);
  padding: 1rem 0.9rem;
  display: flex; flex-direction: column; gap: 0.6rem;
  position: sticky; top: 0; height: 100vh; overflow: auto;
}
.brand { display: grid; gap: 0.15rem; padding: 0.2rem 0.4rem 0.8rem; }
.brand strong { font-size: 1.05rem; letter-spacing: -0.01em; color: var(--text-strong); }
.small { font-size: 0.8rem; }
.muted { color: var(--muted); }
nav { display: grid; gap: 0.15rem; }
.group {
  font-size: 0.72rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.08em;
  font-weight: 700; margin: 0.9rem 0.4rem 0.25rem;
}
.tab {
  display: block; text-decoration: none; color: var(--muted);
  padding: 0.45rem 0.7rem; border-radius: 8px; font-size: 0.95rem; border: 1px solid transparent;
}
.tab:hover { background: var(--accent-wash); color: var(--accent-strong); }
.tab.on { background: var(--accent-wash); border-color: var(--accent); color: var(--accent-strong); font-weight: 600; }
.foot { margin-top: auto; display: grid; gap: 0.5rem; padding: 0.6rem 0.4rem 0; }
.content { min-width: 0; }
main.pad { padding: 1.6rem 1.6rem 3rem; max-width: 1500px; }
@media (max-width: 900px) {
  .frame { grid-template-columns: 1fr; }
  aside { position: static; height: auto; }
}
</style>
