import type {
  AcpAttachCheck,
  AcpBlockedOrigin,
  AcpAuditPage,
  AcpDetailResponse,
  AcpLintPage,
  AcpListRow,
  AcpOp,
  AcpPrivileges,
  AcpRefLintPage,
  AcpSimulation,
  AcpValidation,
  AdminAePage,
  AdminUser,
  CinPage,
  ConsoleLogPage,
  TrashPage,
  TrashRestored,
  DeviceGuide,
  LinkRequestGroup,
  MyAes,
  ResourceView,
  TreePage,
  ExpiredPage,
  ExpiredSummary,
  ExpiryPolicy,
  HitRow,
  Identity,
  Job,
  OrphanScanResult, UnusedResult,
  SessionInfo,
  SubsEndpointsPage,
  SubsSamplePage,
} from './types'

export class AuthError extends Error {}

/** 이미 도는 작업이 있어 거절당했다. 화면이 그 작업을 붙잡아 보여 줄 수 있게 실어 나른다. */
export class BusyError extends Error {
  constructor(
    message: string,
    readonly active: Job | null,
  ) {
    super(message)
  }
}

/** 이 ACP 를 붙이면 막히는 원본이 있다. 화면이 보여 주고 확인을 받은 뒤 confirm 으로 다시 보낸다. */
export class WillBlockError extends Error {
  constructor(
    message: string,
    readonly check: AcpAttachCheck,
  ) {
    super(message)
  }
}

/** 관리 프로세스의 오류 응답 — `{ error: 코드, message, rsc?, dbg?, hint? }`. 화면은 code 로 가르고 message 를 보인다. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly detail: { rsc?: string | null; dbg?: string; hint?: string; blocked?: AcpBlockedOrigin[]; unchecked?: number } = {},
  ) {
    super(message)
  }
}

/** 이 ACP 를 붙이면 막히는 원본이 있다(사용자 경로 — 확인을 받아 confirm 으로 다시 보낸다). */
export class AcpiWillBlockError extends ApiError {
  constructor(
    message: string,
    status: number,
    readonly blocked: AcpBlockedOrigin[],
    readonly unchecked: number,
  ) {
    super(message, 'WILL_BLOCK', status, { blocked, unchecked })
  }
}

// 세션이 사라졌을 때(401) 화면을 로그인으로 돌리는 갈고리 — session.ts 가 건다(순환 참조를 피하려고 여기서 받는다)
let onUnauthorized: (() => void) | null = null
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn
}

async function failure(res: Response): Promise<never> {
  // 세션이 없다는 401(NO_SESSION)만 세션 상실이다. 비밀번호 틀림(BAD_CREDENTIALS) 같은 다른 401 은 문구로 보인다.
  if (res.status === 401) {
    const b0 = (await res.clone().json().catch(() => ({}))) as { error?: string; message?: string }
    if (b0.error === 'NO_SESSION') {
      onUnauthorized?.()
      throw new AuthError(b0.message ?? 'not authenticated')
    }
  }
  const b = (await res.json().catch(() => ({}))) as {
    error?: string
    message?: string
    active?: Job
    check?: AcpAttachCheck
    rsc?: string | null
    dbg?: string
    hint?: string
    blocked?: AcpBlockedOrigin[]
    unchecked?: number
  }
  if (res.status === 409 && b.check) throw new WillBlockError(b.error ?? '막히는 원본이 있다', b.check)
  if (res.status === 409 && b.active) throw new BusyError(b.error ?? '이미 도는 작업이 있다', b.active)
  if (res.status === 409 && b.error === 'WILL_BLOCK' && b.blocked) {
    throw new AcpiWillBlockError(b.message ?? '', res.status, b.blocked, b.unchecked ?? 0)
  }
  throw new ApiError(b.message ?? b.error ?? `HTTP ${res.status}`, b.error ?? `HTTP_${res.status}`, res.status, {
    rsc: b.rsc,
    dbg: b.dbg,
    hint: b.hint,
  })
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin' })
  if (!res.ok) return failure(res)
  return res.json() as Promise<T>
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) return failure(res)
  return res.json() as Promise<T>
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return send<T>('POST', path, body)
}
function put<T>(path: string, body?: unknown): Promise<T> {
  return send<T>('PUT', path, body)
}
function del<T>(path: string): Promise<T> {
  return send<T>('DELETE', path)
}

// ── 로그인 · 가입 · 세션 ───────────────────────────────────────────────────

export function login(login: string, password: string) {
  return post<Identity>('/api/login', { login, password })
}

export async function logout(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
}

export function session() {
  return get<SessionInfo>('/api/session')
}

export async function signupOpen(): Promise<boolean> {
  const r = await get<{ open: boolean }>('/api/signup/open')
  return r.open
}

export function signup(login: string, password: string) {
  return post<Identity>('/api/signup', { login, password })
}

/** 아이디는 바꿀 때만 준다. 성공하면 서버가 새 세션을 준다. */
export function changeCredentials(current: string, password: string, login?: string) {
  const b: { current: string; password: string; login?: string } = { current, password }
  if (login !== undefined && login !== '') b.login = login
  return post<Identity>('/api/account/credentials', b)
}

// ── 일괄 작업 ──────────────────────────────────────────────────────────────

export function startExpiredDelete(ris: string[]) {
  return post<Job>('/api/jobs/expired-delete', { ris })
}

export function startExpiredExtend(ris: string[], et: string) {
  return post<Job>('/api/jobs/expired-extend', { ris, et })
}

export function startOrphanDelete(ris: string[]) {
  return post<Job>('/api/jobs/orphan-delete', { ris })
}
/** 내용이 없는 데이터(lookup 에 ty=4 줄만 있고 cin 에 짝이 없는 것) 삭제. */
export function startCinMissingDelete(ris: string[]) {
  return post<Job>('/api/jobs/cin-missing-delete', { ris })
}

export function getJob(id: string) {
  return get<Job>(`/api/jobs/${encodeURIComponent(id)}`)
}

export function cancelJob(id: string) {
  return post<Job>(`/api/jobs/${encodeURIComponent(id)}/cancel`)
}

/** 지금 도는 작업이 있으면 돌려준다. 화면을 새로 열어도 진행 중인 작업을 놓치지 않는다. */
export async function runningJob(): Promise<Job | null> {
  const { jobs } = await get<{ jobs: Job[] }>('/api/jobs')
  return jobs.find((j) => j.state === 'running') ?? null
}

/** 'YYYYMMDDThhmmss' 를 오늘부터 N일 뒤로 만든다. */
export function etAfterDays(days: number): string {
  const d = new Date(Date.now() + days * 86400000)
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
  )
}

export function expiredSummary() {
  return get<ExpiredSummary>('/api/expired/summary')
}

export function expiredPage(opts: {
  limit?: number
  types?: number[]
  afterEt?: string | null
  afterRi?: string | null
}) {
  const q = new URLSearchParams()
  q.set('limit', String(opts.limit ?? 50))
  if (opts.types?.length) q.set('types', opts.types.join(','))
  if (opts.afterEt) q.set('afterEt', opts.afterEt)
  if (opts.afterRi) q.set('afterRi', opts.afterRi)
  return get<ExpiredPage>(`/api/expired?${q.toString()}`)
}

/** resume:true 면 마지막 결과가 멈춘 자리에서 이어 훑는다(이어갈 것이 없으면 처음부터). */
export function startOrphanScan(opts: { scanCap?: number; sampleCap?: number; resume?: boolean } = {}) {
  return post<Job>('/api/jobs/orphan-scan', opts)
}
export function orphanLast() {
  return get<OrphanScanResult | { none: true }>('/api/orphans/last')
}

// ── 구독 (엔드포인트 롤업) ──────────────────────────────────────────────────

export function subsEndpoints(opts: { limit?: number } = {}) {
  return get<SubsEndpointsPage>(`/api/subs/endpoints?limit=${opts.limit ?? 100}`)
}
export function subsSample(endpoint: string, limit = 200) {
  return get<SubsSamplePage>(`/api/subs/sample?endpoint=${encodeURIComponent(endpoint)}&limit=${limit}`)
}
export function startSubDelete(ris: string[]) {
  return post<Job>('/api/jobs/sub-delete', { ris })
}

// ── ACP ────────────────────────────────────────────────────────────────────

export function acpList(opts: { limit?: number; afterRi?: string | null } = {}) {
  const q = new URLSearchParams()
  q.set('limit', String(opts.limit ?? 100))
  if (opts.afterRi) q.set('afterRi', opts.afterRi)
  return get<{ rows: AcpListRow[]; more: boolean; nextRi: string | null }>(`/api/acp?${q}`)
}

export function acpDetail(ri: string) {
  return get<AcpDetailResponse>(`/api/acp/detail?ri=${encodeURIComponent(ri)}`)
}

export function acpLint(opts: { limit?: number; afterRi?: string | null } = {}) {
  const q = new URLSearchParams()
  q.set('limit', String(opts.limit ?? 200))
  if (opts.afterRi) q.set('afterRi', opts.afterRi)
  return get<AcpLintPage>(`/api/acp/lint?${q}`)
}

/** 이어보기가 없다 — 서버 주석 참고. 상한에 걸리면 capped 로만 알려 준다. */
export function acpLintRefs(opts: { maxRefs?: number } = {}) {
  const q = new URLSearchParams()
  if (opts.maxRefs) q.set('maxRefs', String(opts.maxRefs))
  return get<AcpRefLintPage>(`/api/acp/lint-refs?${q}`)
}

/**
 * @param acpiOverride 저장하지 않은 상태로 물어본다 — "이 ACP 를 떼면?" 미리보기.
 *   빈 배열도 의미가 있으므로 undefined 와 구분해서 넘긴다.
 */
export function acpSimulate(body: {
  ri: string
  origins: string[]
  ops: AcpOp[]
  acpiOverride?: string[]
}) {
  return post<AcpSimulation>('/api/acp/simulate', body)
}

/**
 * AE 하나의 aei(원본)와 지금 붙은 acpi. AE 가 아니거나 없으면 던진다.
 * 시뮬레이터가 실제로 푼 값이라 따로 조회 경로를 두지 않는다.
 */
export async function readAe(ri: string): Promise<{ aei: string; acpi: string[] }> {
  const s = await acpSimulate({ ri, origins: ['__probe__'], ops: ['RETRIEVE'] })
  if (s.ty !== 2) throw new Error('대상은 AE 여야 합니다 (잠금 단위는 AE 하나입니다)')
  return { aei: s.cr, acpi: s.acpi ?? [] }
}

export function acpValidate(field: 'pv' | 'pvs', value: unknown) {
  return post<AcpValidation>('/api/acp/validate', { field, value })
}

/** 보낸 것만 바뀐다 — pv 만 넘기면 pvs 는 그대로 남는다. */
export function acpSave(ri: string, body: { pv?: AcpPrivileges; pvs?: AcpPrivileges }) {
  return post<{ ok: boolean; status: number; rsc: string | null }>('/api/acp/save', {
    ri,
    ...body,
  })
}

/**
 * 저장하지 않은 본문으로 판정을 미리 본다.
 * acpRowsOverride 는 {ri, pv, pvs} 행 배열이다 — 저장된 같은 ACP 를 대신하고 나머지는 그대로다.
 * acpi 를 주면 대상에 그것이 붙었다고 본다. 아직 붙지 않은 ACP 를 볼 때는 **반드시** 준다 —
 * 안 주면 대상의 저장된 acpi(없으면 기본 정책)로 판정해 그 본문을 보지 않는다.
 */
export function acpSimulateWithRows(body: {
  ri: string
  origins: string[]
  ops: AcpOp[]
  rows: { ri: string; pv?: AcpPrivileges; pvs?: AcpPrivileges }[]
  acpi?: string[]
}) {
  return post<AcpSimulation>('/api/acp/simulate', {
    ri: body.ri,
    origins: body.origins,
    ops: body.ops,
    acpRowsOverride: body.rows,
    acpiOverride: body.acpi,
  })
}

export function acpCreate(body: { parentRi: string; rn: string; pv: AcpPrivileges; pvs: AcpPrivileges }) {
  return post<{ ok: boolean; ri: string; status: number; rsc: string | null }>('/api/acp/create', body)
}

/**
 * 잠금 단위는 AE 하나다 — 백엔드가 그 외 타입을 거절한다.
 * 막히는 원본이 있으면 저장하지 않고 WillBlockError 를 던진다. 확인을 받았으면 confirm 을 준다.
 */
export function acpAttach(body: { targetRi: string; acpi: string[]; confirm?: boolean }) {
  return post<{ ok: boolean; status: number; rsc: string | null }>('/api/acp/attach', body)
}

export function acpAudit(opts: { ri?: string; limit?: number; afterId?: number | null } = {}) {
  const q = new URLSearchParams()
  q.set('limit', String(opts.limit ?? 50))
  if (opts.ri) q.set('ri', opts.ri)
  if (opts.afterId) q.set('afterId', String(opts.afterId))
  return get<AcpAuditPage>(`/api/acp/audit?${q}`)
}

/** 'YYYYMMDDThhmmss' → '2025-06-01 00:00' */
export function fmtTime(t: string): string {
  if (!/^\d{8}T\d{6}$/.test(t)) return t || '—'
  return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)} ${t.slice(9, 11)}:${t.slice(11, 13)}`
}

/** 만료된 지 며칠 지났는가. 음수면 아직 안 지났다. */
export function daysSince(et: string, asOf: string): number | null {
  const p = (t: string) =>
    /^\d{8}T\d{6}$/.test(t)
      ? Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8), +t.slice(9, 11), +t.slice(11, 13))
      : null
  const a = p(et)
  const b = p(asOf)
  if (a === null || b === null) return null
  return Math.floor((b - a) / 86400000)
}

// ── 정책·관측 ──────────────────────────────────────────────────────────────

export function expiredPolicy() {
  return get<ExpiryPolicy>('/api/expired/policy')
}

export function statsHit() {
  return get<{ asOf: string; rows: HitRow[] }>('/api/stats/hit')
}
export function statsTotalAe() {
  return get<{ total: number }>('/api/stats/total-ae')
}
export function statsTotalCbs() {
  return get<{ total: number }>('/api/stats/total-cbs')
}

export function jobList() {
  return get<{ jobs: Job[] }>('/api/jobs')
}

// ── 사용자 · 관리자 화면 ───────────────────────────────────────────────────
// 읽기(tree · resource · cin)는 사용자(/api/me)와 관리자(/api/admin)가 같은 모양이고, 가운데 한 조각만 다르다.

function readers(who: 'me' | 'admin') {
  return {
    /** ri 의 자식(cin 이 아닌 것). cursor 는 응답의 next 를 그대로 되돌려 준다. */
    tree(ri: string, cursor?: string | null) {
      const q = new URLSearchParams({ ri })
      if (cursor) q.set('cursor', cursor)
      return get<TreePage>(`/api/${who}/tree?${q}`)
    },
    resource(ri: string) {
      return get<ResourceView>(`/api/${who}/resource?ri=${encodeURIComponent(ri)}`)
    },
    /** 컨테이너 pi 의 cin, 최신부터. */
    cin(pi: string, cursor?: string | null) {
      const q = new URLSearchParams({ pi })
      if (cursor) q.set('cursor', cursor)
      return get<CinPage>(`/api/${who}/cin?${q}`)
    },
  }
}

export const me = {
  ...readers('me'),
  aes() {
    return get<MyAes>('/api/me/aes')
  },
  linkRequest(aei: string, memo: string) {
    return post<{ rid: number }>('/api/me/link-requests', { aei, memo })
  },
  guide(aei: string) {
    return get<DeviceGuide>(`/api/me/aes/guide?aei=${encodeURIComponent(aei)}`)
  },
  /** aei 를 비우면 CSE 가 정한다(Origin S). */
  createAe(b: { aei?: string; rn: string; api: string; rr: boolean }) {
    const body: { aei?: string; rn: string; api: string; rr: boolean } = { rn: b.rn, api: b.api, rr: b.rr }
    if (b.aei) body.aei = b.aei
    return post<{ aei: string; ri: string }>('/api/me/aes', body)
  },
  /** ty 3 컨테이너 · 23 구독 · 1 ACP(AE 바로 아래) · 4 cin. */
  create(parent: string, ty: number, attrs: Record<string, unknown>) {
    return post<{ ok: boolean; rsc: string }>('/api/me/resources', { parent, ty, attrs })
  },
  update(ri: string, attrs: Record<string, unknown>) {
    return put<{ ok: boolean; rsc: string }>('/api/me/resources', { ri, attrs })
  },
  /** AE 를 지울 때는 confirmAei 에 그 aei 를 다시 적는다. */
  remove(ri: string, confirmAei?: string) {
    const q = new URLSearchParams({ ri })
    if (confirmAei) q.set('confirmAei', confirmAei)
    return del<{ ok: boolean; rsc: string }>(`/api/me/resources?${q}`)
  },
  /** 막히는 원본이 있으면 AcpiWillBlockError 를 던진다. 확인을 받았으면 confirm 을 true 로. */
  setAcpi(ri: string, acpi: string[], confirm = false) {
    const b: { ri: string; acpi: string[]; confirm?: boolean } = { ri, acpi }
    if (confirm) b.confirm = true
    return put<{ ok: boolean; rsc: string }>('/api/me/acpi', b)
  },
}

export const admin = {
  ...readers('admin'),
  users() {
    return get<{ users: AdminUser[] }>('/api/admin/users')
  },
  setRole(aid: number, role: 'user' | 'admin') {
    return post<{ ok: boolean }>(`/api/admin/users/${aid}/role`, { role })
  },
  setStatus(aid: number, status: 'active' | 'suspended') {
    return post<{ ok: boolean }>(`/api/admin/users/${aid}/status`, { status })
  },
  resetPassword(aid: number, password: string) {
    return post<{ ok: boolean }>(`/api/admin/users/${aid}/password`, { password })
  },
  setQuota(aid: number, quota: number) {
    return post<{ ok: boolean }>(`/api/admin/users/${aid}/quota`, { quota })
  },
  removeUser(aid: number) {
    return del<{ ok: boolean }>(`/api/admin/users/${aid}`)
  },
  aes(opts: { q?: string; linked?: string; expired?: string; sort?: string; cursor?: string | null } = {}) {
    const q = new URLSearchParams()
    if (opts.q) q.set('q', opts.q)
    if (opts.linked) q.set('linked', opts.linked)
    if (opts.expired) q.set('expired', opts.expired)
    if (opts.sort) q.set('sort', opts.sort)
    if (opts.cursor) q.set('cursor', opts.cursor)
    return get<AdminAePage>(`/api/admin/aes?${q}`)
  },
  createAe(b: { aei?: string; rn: string; api: string; rr: boolean; owner?: number | null }) {
    const body: { aei?: string; rn: string; api: string; rr: boolean; owner?: number } = { rn: b.rn, api: b.api, rr: b.rr }
    if (b.aei) body.aei = b.aei
    if (b.owner) body.owner = b.owner
    return post<{ aei: string; ri: string }>('/api/admin/aes', body)
  },
  /** aid 가 null 이면 연결을 푼다. */
  setOwner(aei: string, aid: number | null) {
    return post<{ ok: boolean }>('/api/admin/aes/owner', { aei, aid })
  },
  removeResource(ri: string) {
    return del<{ ok: boolean; rsc: string }>(`/api/admin/resources?ri=${encodeURIComponent(ri)}`)
  },
  extendExpiry(ri: string, et: string) {
    return post<{ ok: boolean; rsc: string }>('/api/admin/resources/expiry', { ri, et })
  },
  /** 접근 복구 — acpi 를 통째로 바꾼다(빈 목록이면 뗀다). */
  setAcpi(ri: string, acpi: string[]) {
    return put<{ ok: boolean; rsc: string }>('/api/admin/acpi', { ri, acpi })
  },
  linkRequests() {
    return get<LinkRequestGroup[]>('/api/admin/link-requests')
  },
  approve(rid: number) {
    return post<{ ok: boolean; aei: string }>(`/api/admin/link-requests/${rid}/approve`)
  },
  reject(rid: number) {
    return post<{ ok: boolean; aei: string }>(`/api/admin/link-requests/${rid}/reject`)
  },
  log(before?: number | null) {
    return get<ConsoleLogPage>(`/api/admin/log${before ? `?before=${before}` : ''}`)
  },
  trash(before?: number | null) {
    return get<TrashPage>(`/api/admin/trash${before ? `?before=${before}` : ''}`)
  },
  restoreTrash(tid: number) {
    return post<TrashRestored>(`/api/admin/trash/${tid}/restore`)
  },
  /** 보관 기간을 기다리지 않고 비운다. 지우는 것은 Mobius 의 주기 작업이다. */
  purgeTrash(tid: number) {
    return post<{ ok: boolean }>(`/api/admin/trash/${tid}/purge`)
  },
}

// ── 오류 문구 ──────────────────────────────────────────────────────────────

/** 알려진 오류 코드의 화면 문구. 모르는 코드는 서버가 준 message 를 그대로 보인다(R16). */
const CODE_TEXT: Record<string, string> = {
  BAD_CREDENTIALS: '아이디 또는 비밀번호가 맞지 않습니다.',
  LOCKED: '실패가 많아 잠겼습니다. 잠시 뒤에 다시 하세요.',
  TOO_MANY: '시도가 너무 많습니다. 잠시 뒤에 다시 하세요.',
  SUSPENDED: '정지된 계정입니다. 관리자에게 문의하세요.',
  DEFAULT_PASSWORD_LOCAL_ONLY: '기본 비밀번호는 서버에서 직접(127.0.0.1 또는 ssh -L) 접속할 때만 쓸 수 있습니다.',
  INSECURE: 'HTTPS 로 접속해야 합니다.',
  SIGNUP_CLOSED: '지금은 가입을 받지 않습니다.',
  RESERVED_LOGIN: '쓸 수 없는 아이디입니다.',
  BAD_LOGIN: '아이디는 영소문자·숫자·_.- 3~32자입니다.',
  BAD_PASSWORD: '비밀번호가 규칙에 맞지 않습니다(8자 이상).',
  LOGIN_TAKEN: '이미 있는 아이디입니다.',
  MUST_CHANGE: '먼저 아이디와 비밀번호를 바꿔야 합니다.',
  ADMIN_ONLY: '관리자만 쓸 수 있습니다.',
  BAD_ORIGIN: '다른 출처에서 온 요청입니다. 이 콘솔 주소로 접속하세요.',
  BAD_HOST: '이 이름으로는 콘솔을 쓸 수 없습니다. IP 주소로 접속하세요.',
  NO_SESSION: '로그인이 필요합니다.',
  NOT_FOUND: '없거나 볼 수 없는 리소스입니다.',
  NOT_VISIBLE: '보관 한도 밖이라 보이지 않는 cin 입니다.',
  RETRIEVAL_DISABLED: '컨테이너가 조회를 막아 둔 cin 입니다.',
  QUOTA: 'AE 상한에 닿았습니다. 관리자에게 늘려 달라고 요청하세요.',
  LINKED_ELSEWHERE: '이미 다른 계정에 연결된 aei 입니다. 연결 요청을 하세요.',
  BAD_AEI: 'aei 는 공백 없는 인쇄 가능한 ASCII 45자 이하이고 / 로 시작하지 않아야 합니다.',
  RESERVED_AEI: '쓸 수 없는 aei 입니다.',
  ALREADY_LINKED: '이미 계정에 연결된 AE 입니다. 연결을 바꾸려면 관리자에게 문의하세요.',
  ALREADY_REQUESTED: '이미 같은 AE 에 연결 요청을 보냈습니다. 관리자의 승인을 기다리세요.',
  MEMO_TOO_LONG: '메모가 너무 깁니다.',
  MEMO_CHARSET: '메모에 쓸 수 없는 글자가 들어 있습니다.',
  NO_AE: '그런 AE 가 없습니다.',
  NOT_PENDING: '이미 처리된 요청입니다.',
  CONFIRM_AEI: 'AE 를 지우려면 그 aei 를 다시 입력해야 합니다.',
  NOT_ALLOWED: '이 콘솔에서 할 수 없는 일입니다.',
  CSE_DISABLED: 'Mobius 주소가 설정되지 않아 쓰기를 할 수 없습니다.',
  CSE_UNREACHABLE: 'Mobius 에 닿지 못했습니다. 잠시 뒤에 다시 하세요.',
  LAST_ADMIN: '마지막 활성 관리자는 내리거나 정지하거나 지울 수 없습니다.',
  NO_ACCOUNT: '그런 계정이 없습니다.',
  NO_REQUEST: '그런 요청이 없습니다.',
  BAD_ET: '만료 시각이 형식(YYYYMMDDThhmmss)에 맞지 않거나 과거입니다.',
}

/**
 * 오류를 화면 문구로. 쓰기 오류는 hint 를 먼저, 없으면 rsc·dbg, 그 밖에는 코드별 문구, 모르는 코드는 message.
 */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const d = e.detail
    if (d.hint) return d.hint
    if (e.code === 'CSE') {
      const parts = [d.rsc ? `Mobius 응답 ${d.rsc}` : '', d.dbg ?? ''].filter(Boolean)
      return parts.length ? parts.join(' — ') : e.message
    }
    return CODE_TEXT[e.code] ?? e.message
  }
  return e instanceof Error ? e.message : String(e)
}

/** 오래 쓰지 않은 리소스 찾기. months 는 6 · 12 · 24 · 36 가운데 하나. */
export function startUnusedScan(months: number) {
  return post<Job>('/api/jobs/unused-scan', { months })
}
export function unusedLast() {
  return get<UnusedResult | { none: true }>('/api/unused/last')
}
