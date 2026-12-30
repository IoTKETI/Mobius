'use strict';
/*
 * 원격 CSE(ATS f_cse_registerRemoteCse) — csr 을 이 CSE 에 등록한다. poa 를 주면 rr=true(m_createRemoteCSE_poa).
 * 돌려주는 csi 는 '/' 로 시작한다. 원격 CSE 안의 리소스는 만들지 않는다(f_generateAndSetLocalResource — ri 만 정한다).
 */
async function remote_cse(t, poa) {
    var name = t.uniq('atscse');
    var csi = '/' + name;
    var body = { rn: name, cb: csi + '/' + name, csi: csi, rr: !!poa, srv: ['1', '2', '2a', '3'] };
    if (poa) { body.poa = [t.recv.url(name)]; }
    var r = await t.send({ op: 'create', to: t.addr(null), fr: csi, ty: 16, pc: { 'm2m:csr': body } });
    if (r.rsc !== 2001) { t.inconc('앞준비: remoteCSE 등록이 ' + (r.rsc || r.status || r.error) + ' — ' + (r.text || '').slice(0, 160)); }
    var res = r.pc && r.pc['m2m:csr'];
    t.created.push({ type: 'csr', ty: 16, rn: name, ri: res && res.ri, parent: null, origin: csi });
    return { name: name, csi: csi };
}

module.exports = remote_cse;
