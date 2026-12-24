import { reactive, ref } from 'vue'
import { session as fetchSession, setUnauthorizedHandler, AuthError } from './api'
import type { AcpConfig, Identity, WriteInfo } from './types'

/** The signed-in account. An empty login means there is no session. */
export const state = reactive({
  login: '',
  role: '' as '' | 'user' | 'admin',
  mustChange: false,
  /** Whether the server has been asked at least once; the router guard waits for it before the first navigation */
  loaded: false,
})

const OFFLINE: WriteInfo = { enabled: false, target: null, superuser: false }
// Settings for the admin screens (formerly provided by App); filled only for an administrator
export const backend = ref('')
export const write = ref<WriteInfo>(OFFLINE)
export const acpCfg = ref<AcpConfig | null>(null)

export function clear() {
  state.login = ''
  state.role = ''
  state.mustChange = false
  backend.value = ''
  write.value = OFFLINE
  acpCfg.value = null
}

/** Applies a login, signup or credential-change response as is. The admin settings are fetched by refresh(). */
export function apply(id: Identity) {
  state.login = id.login
  state.role = id.role
  state.mustChange = id.mustChange
  state.loaded = true
}

/** Reads the server session again. Clears it when there is no session (401). Other errors are thrown. */
export async function refresh(): Promise<void> {
  try {
    const s = await fetchSession()
    state.login = s.login
    state.role = s.role
    state.mustChange = s.mustChange
    backend.value = s.backend ?? ''
    write.value = s.write ?? OFFLINE
    acpCfg.value = s.acp ?? null
  } catch (e) {
    if (!(e instanceof AuthError)) throw e
    clear()
  } finally {
    state.loaded = true
  }
}

export function signedIn(): boolean {
  return state.login !== ''
}

// When another request gets a 401, clear the session; the router sends the next navigation to /login
setUnauthorizedHandler(() => {
  if (state.login !== '') clear()
})
