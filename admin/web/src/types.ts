// oneM2M attribute names are two-letter abbreviations, so the type definitions serve as documentation.
//   ri  resourceID (structured path, e.g. /Mobius/AE/CNT)
//   pi  parentID (the parent's structured path)
//   ty  resourceType (number)
//   rn  resourceName
//   ct  creationTime, lt  lastModifiedTime, et  expirationTime
//       all 'YYYYMMDDThhmmss' strings, so string comparison sorts them

export interface ExpiredRow {
  ri: string
  pi: string
  ty: number
  rn: string
  et: string
  ct: string
  lt: string
}

export interface ExpiredPage {
  asOf: string
  rows: ExpiredRow[]
  /** Whether a next page exists. */
  more: boolean
  nextEt: string | null
  nextRi: string | null
  typeNames: Record<string, string>
}

/** Number of expired resources, contentInstances left out. */
export interface ExpiredSummary {
  asOf: string
  counted: number
  byType: Record<string, number>
  typeNames: Record<string, string>
}

export interface OrphanRow {
  ri: string
  /** Parent path. It is not in lookup, which is what makes the row unconnected. */
  pi: string
  ty: number
  rn: string
  ct: string
}

/** The result file of one unconnected-resource detection job. Not a count; a sample. */
export interface OrphanScanResult {
  runId: string
  startedAt: string
  endedAt: string | null
  cancelled: boolean
  scanCap: number
  sampleCap: number
  /** Scanned rows, accumulated across resumed scans. scanCapped is whether this run stopped at the cap. */
  scanned: number
  scanCapped: boolean
  orphans: OrphanRow[]
  sampleTruncated: boolean
  lookupOnlyCin: { rows: { ri: string; pi: string; rn: string; ct: string }[]; scanned: number; scanCapped: boolean; sampleTruncated: boolean }
  /** Whether the previous result was continued; runs is the length of that chain. */
  continued: boolean
  runs: number
  /** Whether the whole table has been scanned. */
  complete: boolean
  /** Whether a stopping point remains so the scan can be continued; the screen's resume button reads this. */
  resumable: boolean
  resume: { s1: { cursor: string | null; done: boolean }; s2: { cursor: string | null; done: boolean } }
  typeNames: Record<string, string>
}

/** The top of one unused branch. Counts and sizes are the totals of everything below it. */
export interface UnusedRow {
  ri: string
  ct: string
  /** Last activity: the latest of ct, lt and the last cin of the resource and its descendants */
  last: string
  cni: number
  cbs: number
  /** Number of containers below */
  below: number
}

/** Result file of the unused-resource finder. rows is sorted largest first and may be cut at the cap (count, cni and cbs cover everything). */
export interface UnusedResult {
  runId: string
  startedAt: string
  endedAt: string
  months: number
  cutoff: string
  checked: { ae: number; cnt: number }
  /** Number of AEs and containers that could not be checked because their parent row is missing */
  unreached: number
  truncated: boolean
  ae: { count: number; cni: number; cbs: number; rows: UnusedRow[] }
  cnt: { count: number; cni: number; cbs: number; groups: { pi: string; count: number; cni: number; cbs: number; rows: UnusedRow[] }[] }
}

// ── Batch jobs ──

export type JobKind = 'expired-delete' | 'expired-extend' | 'orphan-delete' | 'orphan-scan' | 'unused-scan' | 'cin-missing-delete' | 'sub-delete' | 'selftest'
export type JobState = 'running' | 'done' | 'cancelled' | 'failed'

/**
 * Kinds of skipped targets (SKIP_CATEGORIES in jobs.js).
 *
 *   settled     nothing to do (already gone); done
 *   excluded    judged not to be deleted and left in place; correct to keep
 *   unresolved  could not be decided; needs another look
 */
export type JobSkipCategory = 'settled' | 'excluded' | 'unresolved'

export interface JobOutcome {
  ri: string
  reason: string
  /** Only on skips; older job records may lack it. */
  category?: JobSkipCategory
}

export interface Job {
  id: string
  kind: JobKind
  title: string
  note: string
  state: JobState
  /** The engine's target count. Meaningful only for jobs whose targets are resources (delete, extend). */
  total: number
  processed: number
  /** Progress in the job's own unit, filled in by jobs whose targets are chunks, such as unconnected-resource detection. Without it the screen uses processed/total. */
  progress: { label: string; done: number; total: number | null } | null
  /** One line after the job ends; only the job knows what it found. May be empty. */
  summary: string
  ok: number
  /** Filtered out by the preflight; the sum of the three below. */
  skipped: number
  /** Nothing to do (already gone). */
  settled: number
  /** Judged not to be deleted and left in place. */
  excluded: number
  /** Could not be decided; needs another look. */
  unresolved: number
  failed: number
  failures: JobOutcome[]
  failuresTruncated: boolean
  skips: JobOutcome[]
  skipsTruncated: boolean
  startedAt: string
  finishedAt: string | null
  error: string | null
  cancelRequested: boolean
}

export interface WriteInfo {
  /** Whether a Mobius address is configured; without it the console is read-only. */
  enabled: boolean
  target: string | null
  /** Whether the console connects as superUser, which passes every ACP. */
  superuser: boolean
}

export interface AcpConfig {
  /** 'observe' sends denials out as allowed; left on, ACP is disabled. */
  observeMode: string
  /** 'creator' lets only the creator and the superuser attach the first acpi. */
  attachPolicy: string
  defaultPolicy: string
  audit: string
  denyLog: string
  /** When 'off', the paths of locked containers appear as is in parent discovery and the simulator overstates the protection. */
  discoveryFilter: string
}

/** The expiry policy decided by the core. The screen reads only this and keeps no constants. */
export interface ExpiryPolicy {
  autoDeletedTypes: number[]
  etExtendableTypes: number[]
  undeletableTypes: number[]
  typeNames: Record<string, string>
}

export interface HitRow { ct: string; http: number; mqtt: number; coap: number; ws: number }

// ── Subscriptions (endpoint rollup) ──

/** One row of subscriptions grouped by nu endpoint (scheme://host). */
export interface SubsEndpoint {
  endpoint: string
  total: number
  /** Subscriptions that cannot be notified; candidates for batch deletion. */
  broken: number
  /** Subscriptions that can be sent to but whose receiver is unconfirmed; a person picks them one by one. */
  suspect: number
  sample: string[]
}

export interface SubsEndpointsPage {
  endpoints: SubsEndpoint[]
  endpointsTruncated: boolean
  scanned: number
  capped: boolean
  audit: { scanned: number; capped: boolean; findingsTruncated: boolean; bySeverity: Record<string, number>; byReason: Record<string, number> }
}

/** One subscription row carrying the verdict of the core subscription audit (audit_subscriptions). */
export interface SubsSampleRow {
  ri: string
  pi: string
  nu: string[]
  enc: unknown
  cr: string
  severity: 'broken' | 'suspect' | null
  reason: string | null
}

export interface SubsSamplePage {
  rows: SubsSampleRow[]
  more: boolean
  scanned: number
  capped: boolean
}

export interface SessionInfo {
  ok: boolean
  login: string
  role: 'user' | 'admin'
  mustChange: boolean
  /** The three below are sent only to an administrator (who has finished the credential change) */
  backend?: string
  write?: WriteInfo
  acp?: AcpConfig
}

// ── ACP ──

export interface AcpProblem {
  severity: 'error' | 'warn'
  rule: string
  path: string
  message: string
}

export interface AcpListRow {
  ri: string
  pi: string
  rn: string
  ct: string
  lt: string
  et: string
  acpi: string
}

export interface AcpDetail {
  ri: string
  rn: string
  pi: string
  ct: string
  lt: string
  et: string
  acpi: string
  pv: unknown
  pvs: unknown
  pv_parsed: AcpPrivileges | null
  pvs_parsed: AcpPrivileges | null
  /** Whether this ri is really an ACP (ty=1). If false, body_missing below is meaningless. */
  is_acp: boolean
  /** An ACP whose acp body is missing: a half resource whose referencing resources are silently unlocked. Always false when is_acp is false. */
  body_missing: boolean
}

export interface AcpRule {
  acor?: string[]
  acop?: number | string
  acco?: unknown[]
}

export interface AcpPrivileges {
  acr?: AcpRule[]
}

/**
 * One rule in the editor. acor is a comma-separated string, acop the bit sum.
 * extra holds the stored rule's items outside acor and acop (acco time and IP conditions etc.); the screen does not edit them and attaches them unchanged on save.
 */
export interface EditRule {
  acor: string
  acop: number
  extra?: Record<string, unknown>
}

export interface AcpRef {
  ri: string
  ty: number
  rn: string
  pi: string
  acpi: string
  raw: string
  normalized: string
}

export interface AcpRefs {
  refs: AcpRef[]
  refsTruncated: boolean
  scanned: number
  capped: boolean
  broken: number
  unresolved: string[]
  nextRi?: string | null
}

export interface AcpMacpRefs {
  refs: { ri: string; macp: string }[]
  broken: number
}

export interface AcpDetailResponse {
  detail: AcpDetail
  /** null means it could not be checked; not zero. */
  refs: AcpRefs | null
  refsError: string | null
  macpRefs: AcpMacpRefs | null
  macpError: string | null
  problems: AcpProblem[]
}

export interface AcpLintRow {
  ri: string
  rn: string
  ct: string
  lt: string
  et: string
  problems: AcpProblem[]
}

export interface AcpLintPage {
  rows: AcpLintRow[]
  more: boolean
  nextRi: string | null
  counts: { error: number; warn: number; clean: number }
}

export interface AcpRefLintRow {
  ri: string
  ty: number
  rn: string
  acpi: string
  problems: AcpProblem[]
}

export interface AcpRefLintPage {
  rows: AcpRefLintRow[]
  counts: { error: number; warn: number; clean: number }
  scanned: number
  capped: boolean
  broken: number
  unresolved: string[]
}

export type AcpOp =
  | 'CREATE'
  | 'CREATE_SUB'
  | 'RETRIEVE'
  | 'UPDATE'
  | 'DELETE'
  | 'NOTIFY'
  | 'DISCOVERY'

export const ACP_OPS: AcpOp[] = [
  'CREATE',
  'CREATE_SUB',
  'RETRIEVE',
  'UPDATE',
  'DELETE',
  'NOTIFY',
  'DISCOVERY',
]

export interface AcpVerdict {
  origin: string
  op: AcpOp
  allowed: boolean
  code: string
  /** superuser | acr | no_acr_cr | no_acp_row | exhausted | eval_error | default_policy */
  decided_by: string
  acp_ri: string | null
}

/** One acpi element as stored and the actual ri it points to; the two can differ. */
export interface AcpResolvedEntry {
  /** as stored (may be absolute, SP-relative or an sri) */
  given: string
  /** resolved to an internal ri; null when it cannot be resolved */
  ri: string | null
  exists: boolean
}

export interface AcpSimulation {
  ri: string
  ty: number
  cr: string
  /**
   * own | inherited | override | override_inherited | none
   *
   * A property of the resource, not of the originator; independent of the order originators were given. When every originator is short-circuited as superuser the value is null: 'none' would read as 'no ACP', which would be false. A source_unknown warning comes with it.
   */
  source: string | null
  inherited_from?: string | null
  acpi: string[] | null
  resolved?: AcpResolvedEntry[] | null
  matrix: AcpVerdict[]
  warnings: { rule: string; message: string }[]
}

/** One origin that attaching the ACP to the AE would block. */
export interface AcpBlockedOrigin {
  origin: string
  /** Whether this is the AE itself (aei) */
  self: boolean
  /** Number of resources this origin created under the AE (containers, subscriptions and so on; cin are not counted) */
  n: number
  ops: AcpOp[]
}

/** The automatic check before attaching. The server returns this instead of saving when it finds origins that would be blocked (409 WILL_BLOCK). */
export interface AcpAttachCheck {
  ri: string
  aei: string
  ops: AcpOp[]
  checked: number
  /** Number of origins not judged because there were too many */
  unchecked: number
  blocked: AcpBlockedOrigin[]
}

export interface AcpAuditRow {
  id: number
  ts: string
  op: string
  ri: string
  ty: number
  origin: string
  cr: string
  before: string | null
  after: string | null
}

export interface AcpAuditPage {
  rows: AcpAuditRow[]
  more: boolean
  nextId: number | null
}

export interface AcpValidation {
  code: string | null
  path: string | null
  warnings: { rule: string; path: string; message: string }[]
}

/** decided_by values in human words; the basis of the verdict is also 'how to fix it'. */
export const DECIDED_BY_LABEL: Record<string, string> = {
  superuser: '수퍼유저 — ACP 를 보지 않고 통과',
  acr: 'ACP 규칙이 허용',
  no_acr_cr: 'pv 에 acr 이 없어 생성자만 통과',
  no_acp_row: '참조한 ACP 본문이 없음',
  exhausted: '맞는 규칙이 없음',
  eval_error: '평가 중 오류',
  default_policy: 'acpi 가 없어 기본 정책',
}

// ── Account, user screens, admin operations screens ──

export interface Identity {
  login: string
  role: 'user' | 'admin'
  mustChange: boolean
}

export interface TreeRow {
  ri: string
  rn: string
  ty: number
  ct: string
  lt: string
  et: string | null
  sri: string
}
export interface TreePage {
  rows: TreeRow[]
  next: string | null
}
export interface CinRow {
  ri: string
  rn: string
  ct: string
  cs: string | number | null
}
export interface CinPage {
  rows: CinRow[]
  next?: string | null
  disabled?: boolean
}
export interface ResourceView {
  ty: number
  ri: string
  /** `{ 'm2m:ae': { … } }` shape: a single root key */
  body: Record<string, Record<string, unknown>>
  /** AE only: resources other originators created under it */
  otherCreators?: { cr: string; n: number }[]
}

export interface MyAe {
  aei: string
  exists: boolean
  ri: string | null
  rn: string | null
  lbl: string | null
  ct: string | null
  lt: string | null
  et: string | null
}
export interface MyAes {
  aes: MyAe[]
  requests: { rid: number; aei: string; status: string; requested_at: string }[]
  quota: number
  used: number
}
export interface DeviceGuide {
  /** The Mobius address devices connect to. null when it is not configured. Shown as text only, never made into a link */
  base: string | null
  path: string
  origin: string
}

export interface AdminUser {
  aid: number
  login: string
  role: 'user' | 'admin'
  status: 'active' | 'suspended'
  mustChange: boolean
  aeCount: number
  aeQuota: number
  created_at: string
  last_login: string | null
}
export interface AdminAe {
  aei: string
  ri: string
  rn: string
  lbl: string[]
  ct: string
  lt: string
  et: string | null
  owner: string | null
  ownerAid: number | null
  expired: boolean
}
export interface AdminAePage {
  aes: AdminAe[]
  total: number
  more: boolean
  next: string | null
}
export interface LinkRequestGroup {
  aei: string
  ae: { rn: string } | null
  requests: { rid: number; login: string; memo: string | null; requested_at: string }[]
}
export interface ConsoleLogEntry {
  lid: number
  at: string
  aid: number | null
  login: string
  role: string
  action: string
  target: string
  result: string
}
export interface ConsoleLogPage {
  entries: ConsoleLogEntry[]
  more: boolean
  next: number | null
}
