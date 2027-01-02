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

/** Refused because a job is already running. Carries that job so the screen can attach to it and show it. */
export class BusyError extends Error {
  constructor(
    message: string,
    readonly active: Job | null,
  ) {
    super(message)
  }
}

/** Attaching this ACP would block some origins. The screen shows them, asks for confirmation and sends the request again with confirm. */
export class WillBlockError extends Error {
  constructor(
    message: string,
    readonly check: AcpAttachCheck,
  ) {
    super(message)
  }
}

/** Error response of the admin process: `{ error: code, message, rsc?, dbg?, hint? }`. The screen branches on code and shows message. */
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

/** Attaching this ACP would block some origins (user path: after the user confirms, the request is sent again with confirm). */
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

// Hook that sends the screen back to login when the session is gone (401). session.ts sets it; it is passed in here to avoid a circular import.
let onUnauthorized: (() => void) | null = null
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn
}

async function failure(res: Response): Promise<never> {
  // Only a 401 saying there is no session (NO_SESSION) means the session is lost. Other 401s, such as a wrong password (BAD_CREDENTIALS), are shown as messages.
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

// ── Login, signup and session ──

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

/** login is given only when it changes. On success the server issues a new session. */
export function changeCredentials(current: string, password: string, login?: string) {
  const b: { current: string; password: string; login?: string } = { current, password }
  if (login !== undefined && login !== '') b.login = login
  return post<Identity>('/api/account/credentials', b)
}

// ── Batch jobs ──

export function startExpiredDelete(ris: string[]) {
  return post<Job>('/api/jobs/expired-delete', { ris })
}

export function startExpiredExtend(ris: string[], et: string) {
  return post<Job>('/api/jobs/expired-extend', { ris, et })
}

export function startOrphanDelete(ris: string[]) {
  return post<Job>('/api/jobs/orphan-delete', { ris })
}
/** Deletes data without content (a lookup row with ty=4 that has no matching cin row). */
export function startCinMissingDelete(ris: string[]) {
  return post<Job>('/api/jobs/cin-missing-delete', { ris })
}

export function getJob(id: string) {
  return get<Job>(`/api/jobs/${encodeURIComponent(id)}`)
}

export function cancelJob(id: string) {
  return post<Job>(`/api/jobs/${encodeURIComponent(id)}/cancel`)
}

/** Returns the running job if there is one, so a freshly opened screen does not miss a job in progress. */
export async function runningJob(): Promise<Job | null> {
  const { jobs } = await get<{ jobs: Job[] }>('/api/jobs')
  return jobs.find((j) => j.state === 'running') ?? null
}

/** Builds 'YYYYMMDDThhmmss' N days from today. */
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

/** resume:true continues from where the last result stopped (from the beginning when there is nothing to continue). */
export function startOrphanScan(opts: { scanCap?: number; sampleCap?: number; resume?: boolean } = {}) {
  return post<Job>('/api/jobs/orphan-scan', opts)
}
export function orphanLast() {
  return get<OrphanScanResult | { none: true }>('/api/orphans/last')
}

// ── Subscriptions (endpoint rollup) ──

export function subsEndpoints(opts: { limit?: number } = {}) {
  return get<SubsEndpointsPage>(`/api/subs/endpoints?limit=${opts.limit ?? 100}`)
}
export function subsSample(endpoint: string, limit = 200) {
  return get<SubsSamplePage>(`/api/subs/sample?endpoint=${encodeURIComponent(endpoint)}&limit=${limit}`)
}
export function startSubDelete(ris: string[]) {
  return post<Job>('/api/jobs/sub-delete', { ris })
}

// ── ACP ──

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

/** No continuation; see the server comment. When the cap is hit, only capped is reported. */
export function acpLintRefs(opts: { maxRefs?: number } = {}) {
  const q = new URLSearchParams()
  if (opts.maxRefs) q.set('maxRefs', String(opts.maxRefs))
  return get<AcpRefLintPage>(`/api/acp/lint-refs?${q}`)
}

/** @param acpiOverride asks with unsaved state: the 'what if this ACP is detached' preview. An empty array is meaningful, so it is passed distinct from undefined. */
export function acpSimulate(body: {
  ri: string
  origins: string[]
  ops: AcpOp[]
  acpiOverride?: string[]
}) {
  return post<AcpSimulation>('/api/acp/simulate', body)
}

/**
 * The aei (origin) of one AE and the acpi attached to it now. Throws when the resource is missing or not an AE.
 * The values come from the simulator's own resolution, so there is no separate read path.
 */
export async function readAe(ri: string): Promise<{ aei: string; acpi: string[] }> {
  const s = await acpSimulate({ ri, origins: ['__probe__'], ops: ['RETRIEVE'] })
  if (s.ty !== 2) throw new Error('대상은 AE 여야 합니다 (잠금 단위는 AE 하나입니다)')
  return { aei: s.cr, acpi: s.acpi ?? [] }
}

export function acpValidate(field: 'pv' | 'pvs', value: unknown) {
  return post<AcpValidation>('/api/acp/validate', { field, value })
}

/** Only what is sent changes; passing pv alone leaves pvs as it is. */
export function acpSave(ri: string, body: { pv?: AcpPrivileges; pvs?: AcpPrivileges }) {
  return post<{ ok: boolean; status: number; rsc: string | null }>('/api/acp/save', {
    ri,
    ...body,
  })
}

/**
 * Previews the verdict with an unsaved body.
 * acpRowsOverride is an array of {ri, pv, pvs} rows. A row replaces the stored ACP with the same ri; the others stay as stored.
 * When acpi is given, the target is judged as if that list were attached. It is required when previewing an ACP that is not attached yet: without it the target's stored acpi (or the default policy) decides and the body is never looked at.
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
 * The unit of locking is one AE; the backend refuses other types.
 * Throws WillBlockError without saving when some origins would be blocked. Pass confirm once the user has confirmed.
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

/** 'YYYYMMDDThhmmss' -> '2025-06-01 00:00' */
export function fmtTime(t: string): string {
  if (!/^\d{8}T\d{6}$/.test(t)) return t || '—'
  return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)} ${t.slice(9, 11)}:${t.slice(11, 13)}`
}

/** Days since expiry; negative means not yet expired. */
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

// ── Policy and observation ──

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

// ── User and admin screens ──
// Reads (tree, resource, cin) have the same shape for users (/api/me) and administrators (/api/admin); only the middle path segment differs.

function readers(who: 'me' | 'admin') {
  return {
    /** Children of ri (other than cin). cursor is the response's next, passed back as is. */
    tree(ri: string, cursor?: string | null) {
      const q = new URLSearchParams({ ri })
      if (cursor) q.set('cursor', cursor)
      return get<TreePage>(`/api/${who}/tree?${q}`)
    },
    resource(ri: string) {
      return get<ResourceView>(`/api/${who}/resource?ri=${encodeURIComponent(ri)}`)
    },
    /** cins of container pi, newest first. */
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
  /** With aei empty, the CSE assigns it (Origin S). */
  createAe(b: { aei?: string; rn: string; api: string; rr: boolean }) {
    const body: { aei?: string; rn: string; api: string; rr: boolean } = { rn: b.rn, api: b.api, rr: b.rr }
    if (b.aei) body.aei = b.aei
    return post<{ aei: string; ri: string }>('/api/me/aes', body)
  },
  /** ty 3 container, 23 subscription, 1 ACP (directly under the AE), 4 cin. */
  create(parent: string, ty: number, attrs: Record<string, unknown>) {
    return post<{ ok: boolean; rsc: string }>('/api/me/resources', { parent, ty, attrs })
  },
  update(ri: string, attrs: Record<string, unknown>) {
    return put<{ ok: boolean; rsc: string }>('/api/me/resources', { ri, attrs })
  },
  /** When deleting an AE, repeat its aei in confirmAei. */
  remove(ri: string, confirmAei?: string) {
    const q = new URLSearchParams({ ri })
    if (confirmAei) q.set('confirmAei', confirmAei)
    return del<{ ok: boolean; rsc: string }>(`/api/me/resources?${q}`)
  },
  /** Throws AcpiWillBlockError when some origin would be blocked. Once the user confirms, pass confirm as true. */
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
  /** aid null removes the link. */
  setOwner(aei: string, aid: number | null) {
    return post<{ ok: boolean }>('/api/admin/aes/owner', { aei, aid })
  },
  removeResource(ri: string) {
    return del<{ ok: boolean; rsc: string }>(`/api/admin/resources?ri=${encodeURIComponent(ri)}`)
  },
  extendExpiry(ri: string, et: string) {
    return post<{ ok: boolean; rsc: string }>('/api/admin/resources/expiry', { ri, et })
  },
  /** Access recovery: replaces acpi as a whole (an empty list detaches every ACP). */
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
}

// ── Error messages ──

/** Screen text for known error codes. An unknown code shows the message the server sent. */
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

/** Turns an error into a screen message. A write error shows hint first, then rsc and dbg; other errors show the per-code message; an unknown code shows message. */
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

/** Finder for resources unused for a long time. months is one of 6, 12, 24, 36. */
export function startUnusedScan(months: number) {
  return post<Job>('/api/jobs/unused-scan', { months })
}
export function unusedLast() {
  return get<UnusedResult | { none: true }>('/api/unused/last')
}
