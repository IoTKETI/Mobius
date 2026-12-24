import type { AcpPrivileges, EditRule } from '../types'

/** The template set of the ACP operating model: use only the three exceptions, do not create one ACP per resource, and keep the number of ACPs in single digits. */
export const TEMPLATES: { key: string; name: string; hint: string; pv: EditRule[] }[] = [
  { key: 'A', name: 'A · 완전 비공개', hint: '정해진 곳만 봅니다. AE 자신(aei)과 장치 원본도 적어야 장치가 자기 것을 읽고 씁니다.', pv: [{ acor: '', acop: 63 }] },
  { key: 'B', name: 'B · 올리기는 열고, 보는 것만 제한', hint: '장비는 계속 올리고 조회·탐색만 제한합니다. “남이 못 보게”의 대부분이 여기입니다.', pv: [{ acor: '', acop: 63 }, { acor: 'all', acop: 1 }] },
  { key: 'C', name: 'C · 보는 건 열고, 만드는 것만 막기', hint: '읽기는 지금처럼 열되 아무나 데이터를 넣지는 못하게 합니다.', pv: [{ acor: '', acop: 63 }, { acor: 'all', acop: 34 }] },
]

function origins(acor: string) {
  return acor.split(/[\s,]+/).filter(Boolean)
}

/**
 * Returns the rules with the AE itself (aei) at the head of the first rule's acor. Once an ACP applies, the creator must be listed to pass.
 * prev is the aei filled in earlier for another AE: when the parent changes only that one is removed, and entries typed by the user stay.
 */
export function withAei(rules: EditRule[], aei: string, prev = ''): EditRule[] {
  return rules.map((r, i) => {
    if (i !== 0) return { ...r }
    const rest = origins(r.acor).filter((o) => o !== prev && o !== aei)
    return { ...r, acor: [aei, ...rest].filter(Boolean).join(', ') }
  })
}

/**
 * Stored pv/pvs → editor rules. Items outside acor and acop (acco etc.) are kept in extra and toPrivileges attaches them again:
 * saving without them drops the time and IP conditions and widens the access (test/web-acp-rules.test.js).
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
