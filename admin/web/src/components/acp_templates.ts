import type { AcpPrivileges, EditRule } from '../types'

/**
 * 운영 방안이 정한 템플릿 셋. 문서는 "예외 세 가지만 쓴다 / 리소스마다 만들지
 * 않는다 / ACP 개수를 한 자리로 유지한다" 고 못박았다.
 * 출처: docs/superpowers/specs/2026-08-29-acp-operating-model.md
 */
export const TEMPLATES: { key: string; name: string; hint: string; pv: EditRule[] }[] = [
  { key: 'A', name: 'A · 완전 비공개', hint: '정해진 곳만 봅니다. AE 자신(aei)과 장치 원본도 적어야 장치가 자기 것을 읽고 씁니다.', pv: [{ acor: '', acop: 63 }] },
  { key: 'B', name: 'B · 올리기는 열고, 보는 것만 제한', hint: '장비는 계속 올리고 조회·탐색만 제한합니다. “남이 못 보게”의 대부분이 여기입니다.', pv: [{ acor: '', acop: 63 }, { acor: 'all', acop: 1 }] },
  { key: 'C', name: 'C · 보는 건 열고, 만드는 것만 막기', hint: '읽기는 지금처럼 열되 아무나 데이터를 넣지는 못하게 합니다.', pv: [{ acor: '', acop: 63 }, { acor: 'all', acop: 34 }] },
]

function origins(acor: string) {
  return acor.split(/[\s,]+/).filter(Boolean)
}

/**
 * 첫 규칙의 acor 맨 앞에 AE 자신(aei)을 넣은 새 규칙 목록. ACP 가 걸리면 생성자도 적혀 있어야 통과한다.
 * prev 는 앞서 자동으로 넣은 다른 AE 의 aei 다 — 부모를 바꾸면 그것만 빼고 사람이 적은 것은 둔다.
 */
export function withAei(rules: EditRule[], aei: string, prev = ''): EditRule[] {
  return rules.map((r, i) => {
    if (i !== 0) return { ...r }
    const rest = origins(r.acor).filter((o) => o !== prev && o !== aei)
    return { ...r, acor: [aei, ...rest].filter(Boolean).join(', ') }
  })
}

/**
 * 저장된 pv/pvs → 편집 규칙. acor · acop 밖의 항목(acco 등)은 extra 에 들고 있다가 toPrivileges 가 다시 붙인다 —
 * 빠뜨리고 저장하면 시간 · IP 조건이 사라져 권한이 넓어진다(test/web-acp-rules.test.js).
 */
export function fromPrivileges(p: AcpPrivileges | null | undefined): EditRule[] {
  return (p?.acr ?? []).map((r) => {
    const { acor, acop, ...rest } = r as Record<string, unknown>
    const rule: EditRule = { acor: (Array.isArray(acor) ? acor : []).map(String).join(', '), acop: Number(acop) || 0 }
    if (Object.keys(rest).length) rule.extra = rest
    return rule
  })
}

export function toPrivileges(rules: EditRule[]) {
  return { acr: rules.map((r) => ({ ...(r.extra ?? {}), acor: origins(r.acor), acop: r.acop })) }
}
