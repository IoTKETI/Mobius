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
