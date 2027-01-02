/** Small helpers for the screens: type names, path segments, times. */

const TY_NAME: Record<number, string> = {
  1: 'ACP', 2: 'AE', 3: '컨테이너', 4: 'cin', 5: 'CSEBase', 9: '그룹', 10: 'LocationPolicy', 13: 'mgmtObj',
  14: 'node', 16: 'remoteCSE', 23: '구독', 24: 'smd', 28: 'flexContainer', 46: 'multimediaSession',
}

export function tyName(ty: number): string {
  return TY_NAME[ty] ?? `ty ${ty}`
}

/** Parent of a structured path; null directly under the root. */
export function parentOf(ri: string): string | null {
  const i = ri.lastIndexOf('/')
  return i > 0 ? ri.slice(0, i) : null
}

/** The AE's own path (the first two segments) from `/Mobius/ae1/...`. */
export function aeRiOf(ri: string): string {
  return '/' + ri.split('/').filter(Boolean).slice(0, 2).join('/')
}

/** Turns a CSE-relative path from a response (`Mobius/ae/acp`) into the path starting with `/` that write requests take. */
export function asRi(p: string): string {
  return p.startsWith('/') ? p : '/' + p
}

/** Example address with each path segment encoded; used by the guide screen. */
export function encodePath(path: string): string {
  return path.split('/').map((s) => encodeURIComponent(s)).join('/')
}

export function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : []
}

/** Splits input separated by commas or whitespace into a list. */
export function splitList(s: string): string[] {
  return s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)
}

/** Bytes as KB, MB, GB (units of 1024). Only below 1 KB is the value shown in B. */
export function bytes(n: number | null): string {
  if (n === null) return '—'
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB'
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB'
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
  return n.toLocaleString() + ' B'
}
