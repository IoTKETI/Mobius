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
import { state, refresh, signedIn } from './session'

/** Groups of the left navigation; their order is the screen order. */
// Group ids stay the same as the prefixes of route names and paths (judge-*, observe-* ...); only the labels use screen wording. Changing paths would break documentation and bookmarks, so the access-control group (acl) keeps the judge-acp-* routes.
export const GROUPS: { id: string; label: string }[] = [
  { id: 'observe', label: '현황' },
  { id: 'judge', label: '리소스 관리' },
  { id: 'acl', label: '접근권한' },
  { id: 'subs', label: '구독' },
  { id: 'verify', label: '검증' },
  { id: 'ops', label: '운영' },
]

/** Screens shown in the navigation. Screens entered from a list (edit, create, attach) are not here. */
export const NAV: { name: string; group: string; label: string }[] = [
  { name: 'observe-stats', group: 'observe', label: '통계' },
  { name: 'observe-jobs', group: 'observe', label: '작업' },
  { name: 'judge-expired', group: 'judge', label: '만료 리소스' },
  // Route names and paths keep 'orphan'; only the screen wording is 'unconnected'.
  { name: 'judge-orphans', group: 'judge', label: '미연결 리소스' },
  { name: 'judge-unused', group: 'judge', label: '오래 쓰지 않은 리소스' },
  { name: 'judge-acp-problems', group: 'acl', label: 'ACP 문제' },
  { name: 'judge-acp-list', group: 'acl', label: 'ACP 목록' },
  { name: 'judge-acp-sim', group: 'acl', label: 'ACP 테스트' },
  { name: 'subs-endpoints', group: 'subs', label: '엔드포인트' },
  { name: 'verify-selftest', group: 'verify', label: '종합 테스트' },
  { name: 'ops-aes', group: 'ops', label: 'AE 관리' },
  { name: 'ops-requests', group: 'ops', label: '연결 요청' },
  { name: 'ops-users', group: 'ops', label: '사용자' },
  { name: 'ops-log', group: 'ops', label: '콘솔 기록' },
]

/** Navigation for the user role. Administrators use GROUPS/NAV. */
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
  { path: '/ops/users', name: 'ops-users', component: UsersView },
  { path: '/ops/log', name: 'ops-log', component: ConsoleLogView },
]

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null

const routes: RouteRecordRaw[] = [
  // The first screen depends on the role: the guard sends to home() after reading the session (the role is unknown before that)
  { path: '/', name: 'home', component: { render: () => null } },
  { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
  { path: '/signup', name: 'signup', component: SignupView, meta: { public: true } },
  { path: '/account', name: 'account', component: AccountView },
  { path: '/me', name: 'me-aes', component: MyAesView },
  { path: '/me/ae/:aei', name: 'me-ae', component: AeView, props: (r) => ({ admin: false, aei: str(r.params.aei) }) },
  { path: '/me/r/:ri', name: 'me-r', component: ResourceView, props: (r) => ({ admin: false, ri: ri(r) }) },
  { path: '/me/cin/:ri', name: 'me-cin', component: CinView, props: (r) => ({ admin: false, ri: ri(r) }) },
  { path: '/me/guide/:aei', name: 'me-guide', component: DeviceGuideView, props: (r) => ({ aei: str(r.params.aei) }) },
  // Admin screens: the guard sends a user-role account to /me
  // legacy: the existing admin screens, the ones App passes write and acp to
  ...adminRoutes.map((r) => ({ ...r, meta: { admin: true, legacy: true } })),
  ...opsRoutes.map((r) => ({ ...r, meta: { admin: true } })),
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

/** First screen of the signed-in account */
function home(): string {
  return state.role === 'admin' ? '/judge/expired' : '/me'
}

export const router = createRouter({ history: createWebHashHistory(), routes })

// No session: /login. Credential change pending: /account. A user on an admin screen: /me
router.beforeEach(async (to) => {
  if (!state.loaded) {
    try {
      await refresh()
    } catch {
      state.loaded = true // server unreachable: treated as not signed in
    }
  }
  const pub = to.meta.public === true
  if (!signedIn()) return pub ? true : { name: 'login' }
  if (state.mustChange) return to.name === 'account' ? true : { name: 'account' }
  if (pub || to.name === 'home') return home()
  if (to.meta.admin === true && state.role !== 'admin') return { name: 'me-aes' }
  return true
})

/** ri as a route parameter. It contains slashes, so it is always encoded. */
export function riParam(ri: string): string {
  return encodeURIComponent(ri)
}
