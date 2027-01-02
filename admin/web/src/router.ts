import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import ExpiredView from './views/ExpiredView.vue'
import OrphanView from './views/OrphanView.vue'
import UnusedView from './views/UnusedView.vue'
import AcpProblemsView from './views/AcpProblemsView.vue'
import AcpListView from './views/AcpListView.vue'
import AcpSimulateView from './views/AcpSimulateView.vue'
import AcpEditView from './views/AcpEditView.vue'
import AcpCreateView from './views/AcpCreateView.vue'
import AcpAttachView from './views/AcpAttachView.vue'
import SubsView from './views/SubsView.vue'
import StatsView from './views/StatsView.vue'
import JobsView from './views/JobsView.vue'
import SelfTestPlaceholderView from './views/SelfTestPlaceholderView.vue'
import LoginView from './views/LoginView.vue'
import SignupView from './views/SignupView.vue'
import AccountView from './views/AccountView.vue'
import MyAesView from './views/MyAesView.vue'
import AeView from './views/AeView.vue'
import ResourceView from './views/ResourceView.vue'
import CinView from './views/CinView.vue'
import DeviceGuideView from './views/DeviceGuideView.vue'
import AdminAesView from './views/AdminAesView.vue'
import LinkRequestsView from './views/LinkRequestsView.vue'
import UsersView from './views/UsersView.vue'
import ConsoleLogView from './views/ConsoleLogView.vue'
import TrashView from './views/TrashView.vue'
import { state, refresh, signedIn } from './session'

/** 왼쪽 내비의 묶음. 순서가 곧 화면 순서다. */
// 묶음 id 는 라우트 이름·경로의 접두(judge-*, observe-* …)와 같이 두고 **라벨만** 화면 말로
// 바꾼다(사용자 결정 2026-09-07: 현황 → 리소스 관리 → 접근권한 → 구독 → 검증). 경로를 바꾸면
// 문서와 북마크가 깨지므로 접근권한 묶음(acl)도 judge-acp-* 라우트를 그대로 쓴다.
export const GROUPS: { id: string; label: string }[] = [
  { id: 'observe', label: '현황' },
  { id: 'judge', label: '리소스 관리' },
  { id: 'acl', label: '접근권한' },
  { id: 'subs', label: '구독' },
  { id: 'verify', label: '검증' },
  { id: 'ops', label: '운영' },
]

/** 내비에 보이는 화면. 편집·생성·연결처럼 목록에서 들어가는 화면은 여기 없다. */
export const NAV: { name: string; group: string; label: string }[] = [
  { name: 'observe-stats', group: 'observe', label: '통계' },
  { name: 'observe-jobs', group: 'observe', label: '작업' },
  { name: 'judge-expired', group: 'judge', label: '만료 리소스' },
  // 라우트 이름·경로의 orphan 은 그대로 두고 화면 말만 '미연결' 이다(사용자 결정 2026-09-07).
  { name: 'judge-orphans', group: 'judge', label: '미연결 리소스' },
  { name: 'judge-unused', group: 'judge', label: '오래 쓰지 않은 리소스' },
  { name: 'judge-acp-problems', group: 'acl', label: 'ACP 문제' },
  { name: 'judge-acp-list', group: 'acl', label: 'ACP 목록' },
  { name: 'judge-acp-sim', group: 'acl', label: 'ACP 테스트' },
  { name: 'subs-endpoints', group: 'subs', label: '엔드포인트' },
  { name: 'verify-selftest', group: 'verify', label: '종합 테스트' },
  { name: 'ops-aes', group: 'ops', label: 'AE 관리' },
  { name: 'ops-requests', group: 'ops', label: '연결 요청' },
  { name: 'ops-trash', group: 'ops', label: '휴지통' },
  { name: 'ops-users', group: 'ops', label: '사용자' },
  { name: 'ops-log', group: 'ops', label: '콘솔 기록' },
]

/** 사용자(user 역할)의 내비. 관리자는 GROUPS/NAV 를 쓴다. */
export const USER_NAV: { name: string; label: string }[] = [
  { name: 'me-aes', label: '내 AE' },
  { name: 'account', label: '계정' },
]

const ri = (r: { params: { ri?: string | string[] } }) => {
  const v = Array.isArray(r.params.ri) ? r.params.ri[0] : r.params.ri
  return v ? decodeURIComponent(v) : null
}

const adminRoutes: RouteRecordRaw[] = [
  { path: '/judge/expired', name: 'judge-expired', component: ExpiredView },
  { path: '/judge/orphans', name: 'judge-orphans', component: OrphanView },
  { path: '/judge/acp/problems', name: 'judge-acp-problems', component: AcpProblemsView },
  { path: '/judge/acp', name: 'judge-acp-list', component: AcpListView, props: (r) => ({ selected: r.query.ri ? String(r.query.ri) : null }) },
  { path: '/judge/acp/edit/:ri', name: 'judge-acp-edit', component: AcpEditView, props: (r) => ({ ri: ri(r) }) },
  { path: '/judge/acp/create', name: 'judge-acp-create', component: AcpCreateView },
  { path: '/judge/acp/attach/:ri?', name: 'judge-acp-attach', component: AcpAttachView, props: (r) => ({ initialRi: ri(r) }) },
  { path: '/judge/acp/simulate/:ri?', name: 'judge-acp-sim', component: AcpSimulateView, props: (r) => ({ initialRi: ri(r) }) },
  { path: '/subs', name: 'subs-endpoints', component: SubsView },
  { path: '/observe/stats', name: 'observe-stats', component: StatsView },
  { path: '/observe/jobs', name: 'observe-jobs', component: JobsView },
  { path: '/verify/selftest', name: 'verify-selftest', component: SelfTestPlaceholderView },
]

const opsRoutes: RouteRecordRaw[] = [
  { path: '/judge/unused', name: 'judge-unused', component: UnusedView },
  { path: '/ops/aes', name: 'ops-aes', component: AdminAesView },
  { path: '/ops/ae/:ri', name: 'ops-ae', component: AeView, props: (r) => ({ admin: true, ri: ri(r) }) },
  { path: '/ops/r/:ri', name: 'ops-r', component: ResourceView, props: (r) => ({ admin: true, ri: ri(r) }) },
  { path: '/ops/cin/:ri', name: 'ops-cin', component: CinView, props: (r) => ({ admin: true, ri: ri(r) }) },
  { path: '/ops/requests', name: 'ops-requests', component: LinkRequestsView },
  { path: '/ops/trash', name: 'ops-trash', component: TrashView },
  { path: '/ops/users', name: 'ops-users', component: UsersView },
  { path: '/ops/log', name: 'ops-log', component: ConsoleLogView },
]

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null

const routes: RouteRecordRaw[] = [
  // 첫 화면은 역할에 따라 다르다 — 가드가 세션을 읽은 뒤 home() 으로 보낸다(그 전에는 역할을 모른다)
  { path: '/', name: 'home', component: { render: () => null } },
  { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
  { path: '/signup', name: 'signup', component: SignupView, meta: { public: true } },
  { path: '/account', name: 'account', component: AccountView },
  { path: '/me', name: 'me-aes', component: MyAesView },
  { path: '/me/ae/:aei', name: 'me-ae', component: AeView, props: (r) => ({ admin: false, aei: str(r.params.aei) }) },
  { path: '/me/r/:ri', name: 'me-r', component: ResourceView, props: (r) => ({ admin: false, ri: ri(r) }) },
  { path: '/me/cin/:ri', name: 'me-cin', component: CinView, props: (r) => ({ admin: false, ri: ri(r) }) },
  { path: '/me/guide/:aei', name: 'me-guide', component: DeviceGuideView, props: (r) => ({ aei: str(r.params.aei) }) },
  // 관리자 화면 — user 역할이 오면 가드가 /me 로 보낸다
  // legacy: 기존 관리 화면 — App 이 write·acp 를 넘기는 대상
  ...adminRoutes.map((r) => ({ ...r, meta: { admin: true, legacy: true } })),
  ...opsRoutes.map((r) => ({ ...r, meta: { admin: true } })),
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

/** 로그인한 계정의 첫 화면 */
function home(): string {
  return state.role === 'admin' ? '/judge/expired' : '/me'
}

export const router = createRouter({ history: createWebHashHistory(), routes })

// 세션이 없으면 /login, 자격 변경 대기면 /account, user 가 관리자 화면에 오면 /me
router.beforeEach(async (to) => {
  if (!state.loaded) {
    try {
      await refresh()
    } catch {
      state.loaded = true // 서버에 닿지 못하면 로그인 안 된 것으로 둔다
    }
  }
  const pub = to.meta.public === true
  if (!signedIn()) return pub ? true : { name: 'login' }
  if (state.mustChange) return to.name === 'account' ? true : { name: 'account' }
  if (pub || to.name === 'home') return home()
  if (to.meta.admin === true && state.role !== 'admin') return { name: 'me-aes' }
  return true
})

/** ri 를 라우트 파라미터로. 슬래시가 들어 있으므로 반드시 인코딩한다. */
export function riParam(ri: string): string {
  return encodeURIComponent(ri)
}
