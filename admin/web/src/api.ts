import type {
  AcpAttachCheck,
  AcpAuditPage,
  AcpDetailResponse,
  AcpLintPage,
  AcpListRow,
  AcpOp,
  AcpPrivileges,
  AcpRefLintPage,
  AcpSimulation,
  AcpValidation,
  ExpiredPage,
  ExpiredSummary,
  ExpiryPolicy,
  HitRow,
  Job,
  OrphanScanResult,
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

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin' })
  if (res.status === 401) throw new AuthError('not authenticated')
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`)
  }
  return res.json() as Promise<T>
}

async function post<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status === 401) throw new AuthError('not authenticated')
  if (!res.ok) {
    const b = (await res.json().catch(() => ({}))) as { error?: string; active?: Job; check?: AcpAttachCheck }
    if (res.status === 409 && b.check) throw new WillBlockError(b.error ?? '막히는 원본이 있다', b.check)
    if (res.status === 409 && b.active) throw new BusyError(b.error ?? '이미 도는 작업이 있다', b.active)
    throw new Error(b.error ?? `HTTP ${res.status}`)
  }
  return res.json() as Promise<T>
}

export async function login(password: string): Promise<void> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ password }),
  })
  if (res.status === 401) throw new AuthError('비밀번호가 맞지 않습니다')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

export async function logout(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
}

export function session() {
  return get<SessionInfo>('/api/session')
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

export function expiredSummary(cap = 5000) {
  return get<ExpiredSummary>(`/api/expired/summary?cap=${cap}`)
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
