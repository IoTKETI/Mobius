'use strict';
/*
 * 돌리지 않기로 정한 시험 — 이름(정규식)과 이유. 옮긴 시험이 있어도 여기 걸리면 'skip' 이다.
 * PICS 로 가릴 수 있는 것은 pics.js 에 두고, 여기는 PICS 가 없거나 PICS 가 true 인데도 안 하는 것만 둔다.
 * 위에서부터 처음 맞는 것 하나를 쓴다.
 */
module.exports = [
    { match: /^TC_CSE_PCH_004$/, reason: 'IUT 가 원격 CSE 의 pollingChannel 을 만들어 폴링하는 시험 — IN 전용 CSE 가 할 수 없다' },
    { match: /^TC_CSE_PCH_|_PCH(_|$)/, reason: 'pollingChannel(ty 15) 을 구현하지 않는다 — 사용자 결정 2026-12-18. 배포에 poa 없는 rr=false AE 8개뿐, /pcu 요청 32일간 0건' }
];
