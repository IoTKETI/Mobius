import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import ExpiredView from './views/ExpiredView.vue'
import OrphanView from './views/OrphanView.vue'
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

/** Groups of the left navigation; their order is the screen order. */
// Group ids stay the same as the prefixes of route names and paths (judge-*, observe-* ...); only the labels use screen wording. Changing paths would break documentation and bookmarks, so the access-control group (acl) keeps the judge-acp-* routes.
export const GROUPS: { id: string; label: string }[] = [
  { id: 'observe', label: '현황' },
  { id: 'judge', label: '리소스 관리' },
  { id: 'acl', label: '접근권한' },
  { id: 'subs', label: '구독' },
  { id: 'verify', label: '검증' },
]

/** Screens shown in the navigation. Screens entered from a list (edit, create, attach) are not here. */
export const NAV: { name: string; group: string; label: string }[] = [
  { name: 'observe-stats', group: 'observe', label: '통계' },
  { name: 'observe-jobs', group: 'observe', label: '작업' },
  { name: 'judge-expired', group: 'judge', label: '만료 리소스' },
  // Route names and paths keep 'orphan'; only the screen wording is 'unconnected'.
  { name: 'judge-orphans', group: 'judge', label: '미연결 리소스' },
  { name: 'judge-acp-problems', group: 'acl', label: 'ACP 문제' },
  { name: 'judge-acp-list', group: 'acl', label: 'ACP 목록' },
  { name: 'judge-acp-sim', group: 'acl', label: 'ACP 테스트' },
  { name: 'subs-endpoints', group: 'subs', label: '엔드포인트' },
  { name: 'verify-selftest', group: 'verify', label: '종합 테스트' },
]

const ri = (r: { params: { ri?: string | string[] } }) => {
  const v = Array.isArray(r.params.ri) ? r.params.ri[0] : r.params.ri
  return v ? decodeURIComponent(v) : null
}

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/judge/expired' },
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
  { path: '/:pathMatch(.*)*', redirect: '/judge/expired' },
]

export const router = createRouter({ history: createWebHashHistory(), routes })

/** ri as a route parameter. It contains slashes, so it is always encoded. */
export function riParam(ri: string): string {
  return encodeURIComponent(ri)
}
