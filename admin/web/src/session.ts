import { reactive, ref } from 'vue'
import { session as fetchSession, setUnauthorizedHandler, AuthError } from './api'
import type { AcpConfig, Identity, WriteInfo } from './types'

/** 로그인한 계정. login 이 비어 있으면 세션이 없다. */
export const state = reactive({
  login: '',
  role: '' as '' | 'user' | 'admin',
  mustChange: false,
  /** 서버에 한 번이라도 물어봤는가 — 라우터 가드가 첫 이동 전에 기다린다 */
  loaded: false,
})

const OFFLINE: WriteInfo = { enabled: false, target: null, superuser: false }
// 관리자 화면 쪽 설정(기존 App 이 provide 하던 것) — 관리자일 때만 채워진다
export const backend = ref('')
export const write = ref<WriteInfo>(OFFLINE)
export const acpCfg = ref<AcpConfig | null>(null)
/** 지운 리소스를 휴지통에 두는 날. 0 이면 되돌릴 수 없다 */
export const trashDays = ref(0)

export function clear() {
  state.login = ''
  state.role = ''
  state.mustChange = false
  backend.value = ''
  write.value = OFFLINE
  acpCfg.value = null
}

/** 로그인·가입·자격 변경 응답을 그대로 반영한다. 관리자 설정은 refresh() 가 가져온다. */
export function apply(id: Identity) {
  state.login = id.login
  state.role = id.role
  state.mustChange = id.mustChange
  state.loaded = true
}

/** 서버의 세션을 다시 읽는다. 세션이 없으면(401) 비운다. 다른 오류는 던진다. */
export async function refresh(): Promise<void> {
  try {
    const s = await fetchSession()
    state.login = s.login
    state.role = s.role
    state.mustChange = s.mustChange
    trashDays.value = s.trashDays ?? 0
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

// 다른 요청이 401 을 받으면 세션을 비운다 — 라우터가 다음 이동에서 /login 으로 보낸다
setUnauthorizedHandler(() => {
  if (state.login !== '') clear()
})
