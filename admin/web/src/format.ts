/** 화면용 작은 도구들 — 타입 이름 · 경로 조각 · 시각. */

const TY_NAME: Record<number, string> = {
  1: 'ACP', 2: 'AE', 3: '컨테이너', 4: 'cin', 5: 'CSEBase', 9: '그룹', 10: 'LocationPolicy', 13: 'mgmtObj',
  14: 'node', 16: 'remoteCSE', 23: '구독', 24: 'smd', 28: 'flexContainer', 46: 'multimediaSession',
}

export function tyName(ty: number): string {
  return TY_NAME[ty] ?? `ty ${ty}`
}

/** 구조 경로의 부모. 뿌리 바로 아래면 null. */
export function parentOf(ri: string): string | null {
  const i = ri.lastIndexOf('/')
  return i > 0 ? ri.slice(0, i) : null
}

/** `/Mobius/ae1/...` 에서 AE 자신의 경로(앞 두 조각). */
export function aeRiOf(ri: string): string {
  return '/' + ri.split('/').filter(Boolean).slice(0, 2).join('/')
}

/** 응답의 CSE 상대 경로(`Mobius/ae/acp`)를 쓰기 요청이 받는 `/` 로 시작하는 경로로. */
export function asRi(p: string): string {
  return p.startsWith('/') ? p : '/' + p
}

/** 경로 조각마다 인코딩한 예시 주소 조각 — 안내 화면이 쓴다. */
export function encodePath(path: string): string {
  return path.split('/').map((s) => encodeURIComponent(s)).join('/')
}

export function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : []
}

/** 쉼표·공백으로 나눈 입력을 목록으로. */
export function splitList(s: string): string[] {
  return s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)
}

/** 바이트를 KB·MB·GB 로(1024 단위). 1 KB 미만만 B 그대로. */
export function bytes(n: number | null): string {
  if (n === null) return '—'
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB'
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB'
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
  return n.toLocaleString() + ' B'
}
