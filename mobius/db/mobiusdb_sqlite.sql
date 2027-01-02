CREATE TABLE IF NOT EXISTS hit (
    ct TEXT PRIMARY KEY,
    http INTEGER DEFAULT 0,
    mqtt INTEGER DEFAULT 0,
    coap INTEGER DEFAULT 0,
    ws INTEGER DEFAULT 0
);

-- lookup (Base Resource Table)
CREATE TABLE IF NOT EXISTS lookup (
  pi TEXT NOT NULL,
  ri TEXT PRIMARY KEY,
  ty INTEGER NOT NULL,
  ct TEXT NOT NULL,
  st INTEGER NOT NULL,
  rn TEXT NOT NULL,
  lt TEXT NOT NULL,
  et TEXT NOT NULL,
  acpi TEXT,
  lbl TEXT,
  at TEXT,
  aa TEXT,
  sri TEXT,
  spi TEXT,
  -- CIN 의 contentSize / contentInfo 사본. discovery 의 sza / szb / cty 가 본다.
  -- 원본은 cin 에 있지만, discovery 가 lookup 을 훑으면서 거르므로 여기 두면
  -- 후보마다 cin 을 찾아가지 않아도 된다. 이유는 mobius/db/mobiusdb.sql 의
  -- 같은 컬럼 주석에 있다.
  --
  -- NULL 은 "모른다" 다 — CIN 이 아니거나, 아직 백필 안 된 행이다.
  -- 0 으로 두면 본문이 빈 진짜 CIN 과 구분이 안 된다.
  --
  -- MySQL 은 int / varchar(45) 다. SQLite 는 타입 친화라 INTEGER / TEXT 로 적되
  -- 비교할 때 파사드가 numericExpr 로 CAST 를 씌운다(mobius/db/sqlite.js).
  cs INTEGER,
  cnf TEXT,
  -- dynamicAuthorizationConsultationIDs(Release 3 · 마이그레이션 024) — JSON 으로 저장하고 돌려주기만 한다
  -- 이 주석에는 쉼표를 쓰지 않는다 — 마지막 컬럼을 DROP COLUMN 하면 SQLite 가 앞의 쉼표를 거꾸로 찾다가
  -- 주석 속 쉼표에서 멈춰 표 정의가 깨진다(SQLITE_ERROR incomplete input)
  daci TEXT
  -- acpl 은 여기 있었다. SQLite 에만 있던 컬럼인데 저장소 어디서도 읽지
  -- 않았고, 그 값을 채우려고 리소스를 만들 때마다 acp 를 한 번 더 조회했다.
  -- MySQL 에는 애초에 없다. 기존 SQLite DB 에는 컬럼이 남아 있지만
  -- nullable 이라 삽입에 지장이 없다 (마이그레이션 불필요).
);

-- acp (Access Control Policy)
CREATE TABLE IF NOT EXISTS acp (
  ri TEXT PRIMARY KEY,
  pv TEXT NOT NULL,
  pvs TEXT NOT NULL,
  adri TEXT,
  apri TEXT,
  airi TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- acp_audit — ACP 와 acpi 변경 이력.
-- acp 테이블에 cr 컬럼이 없어 "누가 만들었는가" 를 답할 다른 근거가 없고,
-- acpi 를 바꾸면 옛 값이 사라져 되돌릴 수도 없다.
-- lookup 에 FK 를 걸지 않는다 — 리소스를 지운 뒤에도 이력은 남아야 한다.
CREATE TABLE IF NOT EXISTS acp_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  op TEXT NOT NULL,
  ri TEXT NOT NULL,
  ty INTEGER NOT NULL,
  origin TEXT,
  cr TEXT,
  before_val TEXT,
  after_val TEXT
);
CREATE INDEX IF NOT EXISTS idx_acp_audit_ri ON acp_audit (ri);
CREATE INDEX IF NOT EXISTS idx_acp_audit_ts ON acp_audit (ts);

-- 콘솔 포털의 계정 표 넷 (migrations 030 — MySQL 전용 이력, SQLite 는 이 파일이 만든다).
-- 외래키를 두지 않는다 — 계정을 지워도 기록은 남는다. 기록은 lid 내림차순으로 쪽을 넘긴다.
CREATE TABLE IF NOT EXISTS console_account (
  aid INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,
  pw_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 0,
  ae_quota INTEGER NOT NULL DEFAULT 20,
  created_at TEXT NOT NULL,
  last_login TEXT
);
CREATE INDEX IF NOT EXISTS idx_console_account_role_status ON console_account (role, status);

CREATE TABLE IF NOT EXISTS console_ae_link (
  aei TEXT PRIMARY KEY,
  aid INTEGER NOT NULL,
  via TEXT NOT NULL,
  linked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_console_ae_link_aid ON console_ae_link (aid);

CREATE TABLE IF NOT EXISTS console_link_request (
  rid INTEGER PRIMARY KEY AUTOINCREMENT,
  aid INTEGER NOT NULL,
  aei TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_console_link_request_status ON console_link_request (status, rid);
CREATE INDEX IF NOT EXISTS idx_console_link_request_aei ON console_link_request (aei, status);
CREATE INDEX IF NOT EXISTS idx_console_link_request_aid ON console_link_request (aid, status);

CREATE TABLE IF NOT EXISTS console_log (
  lid INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  aid INTEGER,
  login TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL
);

-- cb (CSEBase)
CREATE TABLE IF NOT EXISTS cb (
  ri TEXT PRIMARY KEY,
  cst TEXT NOT NULL,
  csi TEXT NOT NULL,
  srt TEXT NOT NULL,
  poa TEXT NOT NULL,
  nl TEXT NOT NULL,
  ncp TEXT NOT NULL,
  srv TEXT,
  -- supportedContentSerializations — CSE 가 채운다(mobius/cb.js, 마이그레이션 024)
  csz TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- ae (Application Entity)
CREATE TABLE IF NOT EXISTS ae (
  ri TEXT PRIMARY KEY,
  apn TEXT NOT NULL,
  api TEXT NOT NULL,
  aei TEXT NOT NULL,
  poa TEXT NOT NULL,
  "or" TEXT NOT NULL,
  rr TEXT NOT NULL,
  nl TEXT NOT NULL,
  csz TEXT DEFAULT NULL,
  srv TEXT DEFAULT NULL,
  -- Release 3 의 선택 속성(마이그레이션 024) — 저장하고 돌려주기만 한다. 목록·복합형은 JSON
  esi TEXT,
  mei TEXT,
  regs TEXT,
  trps TEXT,
  scp TEXT,
  tren TEXT,
  ape TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- cnt (Container)
CREATE TABLE IF NOT EXISTS cnt (
  ri TEXT PRIMARY KEY,
  cr TEXT NOT NULL,
  mni TEXT NOT NULL,
  mbs TEXT NOT NULL,
  mia TEXT NOT NULL,
  cni TEXT NOT NULL,
  cbs TEXT NOT NULL,
  li TEXT NOT NULL,
  "or" TEXT NOT NULL,
  disr TEXT NOT NULL,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- cnt_hide (한도 밖으로 숨긴 cin 의 경계 — 컨테이너마다 한 행)
CREATE TABLE IF NOT EXISTS cnt_hide (
  ri TEXT PRIMARY KEY,
  ct TEXT NOT NULL,
  cri TEXT NOT NULL,
  hn TEXT NOT NULL,
  hb TEXT NOT NULL,
  FOREIGN KEY (ri) REFERENCES cnt(ri) ON DELETE CASCADE ON UPDATE CASCADE
);

-- cin (ContentInstance)
CREATE TABLE IF NOT EXISTS cin (
  ri TEXT PRIMARY KEY,
  pi TEXT NOT NULL,
  cr TEXT NOT NULL,
  cnf TEXT NOT NULL,
  cs TEXT NOT NULL,
  "or" TEXT NOT NULL,
  con TEXT NOT NULL,
  -- con 의 타입 한 글자(s · n · b · j). NULL 은 020 전에 만든 행 — mobius/con_value.js
  con_type TEXT,
  -- contentRef(Release 3, 마이그레이션 024) — JSON
  conr TEXT,
  -- pi 에는 외래키를 걸지 않는다(MySQL 과 같다). 컨테이너를 휴지통으로 옮기면 그 경로의 cnt 행이 없어지는데
  -- 그 아래 cin 은 그 자리에 둔다 — 옛 DB 에서 떼는 것은 마이그레이션 032 다
  CONSTRAINT cin_ri FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- trash (삭제 휴지통의 항목 — 지운 리소스 하나에 한 행. tid 는 경로의 앞부분이라 다시 쓰지 않는다)
CREATE TABLE IF NOT EXISTS trash (
  tid INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL,
  pi TEXT NOT NULL,
  ty INTEGER NOT NULL,
  fr TEXT,
  dt TEXT NOT NULL,
  due TEXT NOT NULL,
  state TEXT NOT NULL,
  n INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trash_state_due ON trash (state, due);

-- trash_cnt (지운 컨테이너가 두고 간 cin — 원래 경로마다 한 행)
CREATE TABLE IF NOT EXISTS trash_cnt (
  ri TEXT PRIMARY KEY,
  tid INTEGER NOT NULL,
  cni INTEGER NOT NULL,
  cbs INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trash_cnt_tid ON trash_cnt (tid);

CREATE TABLE IF NOT EXISTS sub (
  ri VARCHAR(200) NOT NULL,
  pi VARCHAR(400) DEFAULT NULL,
  enc VARCHAR(45) DEFAULT NULL,
  exc VARCHAR(45) DEFAULT NULL,
  nu VARCHAR(200) DEFAULT NULL,
  gpi VARCHAR(45) DEFAULT NULL,
  nfu VARCHAR(45) DEFAULT NULL,
  bn VARCHAR(45) DEFAULT NULL,
  rl VARCHAR(45) DEFAULT NULL,
  psn VARCHAR(45) DEFAULT NULL,
  pn VARCHAR(45) DEFAULT NULL,
  nsp VARCHAR(45) DEFAULT NULL,
  ln VARCHAR(45) DEFAULT NULL,
  nct VARCHAR(45) DEFAULT NULL,
  nec VARCHAR(45) DEFAULT NULL,
  cr VARCHAR(45) DEFAULT NULL,
  su VARCHAR(45) DEFAULT NULL,
  PRIMARY KEY (ri),
  CONSTRAINT sub_ri FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- ============================================================================
-- 나머지 리소스 타입의 본문 테이블 (2026-12-08)
--
-- 컬럼 이름과 NOT NULL 여부는 mobiusdb.sql 의 같은 표를 그대로 따른다. 본문 insert ·
-- update 는 sql_action 의 BODY_TABLES / BODY_UPDATES 가 두 백엔드에 같은 문장으로 내므로,
-- 여기 컬럼이 하나라도 빠지면 그 타입의 CREATE 가 SQLite 에서만 500 이 된다.
-- 타입은 SQLite 가 TEXT 친화라 전부 TEXT 로 적는다(cnt · sub 와 같은 이유).
--
-- 기존 DB 도 다음 기동에 이 표들을 갖는다 — 이 파일은 기동마다 돌고 IF NOT EXISTS 다.
-- mobiusdb.sql 의 `sri` 표는 만들지 않는다. 어느 타입도 쓰지 않는 레거시다.
-- ============================================================================

-- grp (group, ty 9). mid · macp 는 JSON 배열 문자열이다.
CREATE TABLE IF NOT EXISTS grp (
  ri TEXT PRIMARY KEY,
  cr TEXT NOT NULL,
  mt TEXT NOT NULL,
  cnm TEXT NOT NULL,
  mnm TEXT NOT NULL,
  mid TEXT NOT NULL,
  macp TEXT NOT NULL,
  mtv TEXT NOT NULL,
  csy TEXT NOT NULL,
  gn TEXT NOT NULL,
  spty TEXT,
  nar TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- lcp (locationPolicy, ty 10)
CREATE TABLE IF NOT EXISTS lcp (
  ri TEXT PRIMARY KEY,
  los TEXT NOT NULL,
  lou TEXT NOT NULL,
  lot TEXT NOT NULL,
  lor TEXT NOT NULL,
  loi TEXT NOT NULL,
  lon TEXT NOT NULL,
  lost TEXT NOT NULL,
  cr TEXT NOT NULL,
  lit TEXT,
  gta TEXT,
  gec TEXT,
  aid TEXT,
  rlkl TEXT,
  luec TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- mgo (mgmtObj, ty 13). fwr · bat · dvi · dvc · rbo 가 함께 쓴다.
-- type_resolver 가 mgmtObj 생성을 400 으로 막고 있어 지금은 행이 들어오지 않는다 —
-- 백엔드와 무관한 막음이다(MySQL 도 같다).
CREATE TABLE IF NOT EXISTS mgo (
  ri TEXT PRIMARY KEY,
  mgd TEXT DEFAULT NULL,
  objs TEXT DEFAULT NULL,
  obps TEXT DEFAULT NULL,
  dc TEXT DEFAULT NULL,
  vr TEXT DEFAULT NULL,
  fwnnam TEXT DEFAULT NULL,
  url TEXT DEFAULT NULL,
  ud TEXT DEFAULT NULL,
  uds TEXT DEFAULT NULL,
  btl TEXT DEFAULT NULL,
  bts TEXT DEFAULT NULL,
  dlb TEXT DEFAULT NULL,
  man TEXT DEFAULT NULL,
  mod TEXT DEFAULT NULL,
  dty TEXT DEFAULT NULL,
  fwv TEXT DEFAULT NULL,
  swv TEXT DEFAULT NULL,
  hwv TEXT DEFAULT NULL,
  can TEXT DEFAULT NULL,
  att TEXT DEFAULT NULL,
  cas TEXT DEFAULT NULL,
  cus TEXT DEFAULT NULL,
  ena TEXT DEFAULT NULL,
  dis TEXT DEFAULT NULL,
  rbo TEXT DEFAULT NULL,
  far TEXT DEFAULT NULL,
  cr TEXT DEFAULT NULL,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- nod (node, ty 14)
CREATE TABLE IF NOT EXISTS nod (
  ri TEXT PRIMARY KEY,
  ni TEXT NOT NULL,
  hcl TEXT DEFAULT NULL,
  mgca TEXT DEFAULT NULL,
  cr TEXT DEFAULT NULL,
  hael TEXT,
  hsl TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- csr (remoteCSE, ty 16). poa · srv 는 JSON 배열 문자열이다.
CREATE TABLE IF NOT EXISTS csr (
  ri TEXT PRIMARY KEY,
  cst TEXT NOT NULL,
  poa TEXT NOT NULL,
  cb TEXT NOT NULL,
  csi TEXT NOT NULL,
  mei TEXT NOT NULL,
  tri TEXT NOT NULL,
  rr TEXT NOT NULL,
  nl TEXT NOT NULL,
  srv TEXT DEFAULT NULL,
  esi TEXT,
  trn TEXT,
  csz TEXT,
  dcse TEXT,
  mtcc TEXT,
  egid TEXT,
  tren TEXT,
  ape TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- smd (semanticDescriptor, ty 24). "or" 는 SQLite 예약어라 따옴표로 감싼다(ae · cnt 와 같다).
CREATE TABLE IF NOT EXISTS smd (
  ri TEXT PRIMARY KEY,
  cr TEXT DEFAULT NULL,
  dsp TEXT,
  "or" TEXT,
  soe TEXT DEFAULT NULL,
  rels TEXT DEFAULT NULL,
  dcrp TEXT,
  vlde TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- mms (multimediaSession, Release 3 의 ty 46). 옛 모양(ty 27 · sid · soid · stid)은 migrations/023 이 옮긴다 —
-- 이 문장은 이미 있는 표를 못 고친다.
CREATE TABLE IF NOT EXISTS mms (
  ri TEXT PRIMARY KEY,
  soi TEXT DEFAULT NULL,
  asd TEXT DEFAULT NULL,
  osd TEXT DEFAULT NULL,
  sst TEXT DEFAULT NULL,
  cr TEXT DEFAULT NULL,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- fcnt (flexContainer, ty 28). hd_*(91~98) 여덟 moduleclass 도 이 표를 쓴다 —
-- moduleclass 마다 자기 속성 컬럼(lock · lvl · curT0 …)을 채우고 나머지는 NULL 이다.
CREATE TABLE IF NOT EXISTS fcnt (
  ri TEXT PRIMARY KEY,
  cnd TEXT DEFAULT NULL,
  lock TEXT DEFAULT NULL,
  lvl TEXT DEFAULT NULL,
  curT0 TEXT DEFAULT NULL,
  colSn TEXT DEFAULT NULL,
  powerSe TEXT DEFAULT NULL,
  sus TEXT DEFAULT NULL,
  red TEXT DEFAULT NULL,
  green TEXT DEFAULT NULL,
  blue TEXT DEFAULT NULL,
  brigs TEXT DEFAULT NULL,
  cr TEXT DEFAULT NULL,
  "or" TEXT,
  nl TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- ============================================================================
-- 인덱스
--
-- 여기 있는 CREATE INDEX 는 기동할 때마다 다시 실행된다(IF NOT EXISTS).
-- 이미 쓰던 DB 도 다음 기동에서 자동으로 인덱스를 갖는다.
--
-- 예전에는 SQLite 스키마에 인덱스가 하나도 없었다. MySQL 스키마에는 27개가
-- 있는데 SQLite 쪽에만 빠져 있어서, `where pi = ?` 같은 질의가 전부
-- 풀 테이블 스캔이었다 — 비용이 컨테이너 크기가 아니라 테이블 전체 크기에
-- 비례했다.
--
-- 실측 (lookup 10만 행 + cin 10만 행):
--   select_resource_from_url (매 요청)  14.19ms ->  0.18ms   77배
--   la  (최신 1건)                      11.26ms ->  0.20ms   57배
--   ol  (최고참 1건)                    11.71ms ->  0.22ms   54배
--   cin 집계 (정합 맞추기)              25.74ms ->  0.18ms  146배
--   discovery (자식 목록)               13.93ms ->  4.53ms    3배
-- 인덱스 4개 생성 비용은 10만 행에 약 340ms (기동 시 1회).
-- ============================================================================

-- 부모로 자식을 찾는 모든 질의의 기반.
-- ct, ri 까지 넣어 la/ol 의 ORDER BY 와 delete_oldest 가 정렬 없이 끝난다.
CREATE INDEX IF NOT EXISTS idx_lookup_pi_ty_ct ON lookup (pi, ty, ct, ri);

-- discovery 골격 재귀는 idx_lookup_pi_ty_ct 로 충분하다.
--
-- MySQL 쪽에는 not_cin 가상 컬럼과 (pi, not_cin) 인덱스를 따로 뒀다
-- (migrations/004). 재귀 CTE 안에서 range 접근이 안 되어 "CIN 이 아니다" 를
-- 등치로 만들어야 했기 때문이다. SQLite 는 두 가지 이유로 대상이 아니다:
--   1. INVISIBLE 컬럼이 없어서 만들면 `select *` 응답에 그대로 샌다
--   2. 임베디드 규모라 ty <> 4 를 필터로 처리해도 문제되지 않는다
-- 파사드가 백엔드별 조건을 낸다 — mobius/db/sqlite.js 의 notCinPredicate.

-- sri 인덱스는 이 파일 맨 끝에 UNIQUE 로 있다(이유는 그 자리에).

-- 만료 리소스 조회.
CREATE INDEX IF NOT EXISTS idx_lookup_et ON lookup (et);

-- cin 을 부모로 묶어 세는 질의(정합 맞추기, delete_oldest).
-- cs 까지 넣으면 sum(cs) 가 인덱스만 읽고 끝난다.
CREATE INDEX IF NOT EXISTS idx_cin_pi ON cin (pi, ri, cs);

-- 알림 라우팅의 원천. sgn.check 가 쓰기마다 `sub where pi = ?` 를 한 번 읽는다
-- (MySQL 은 migrations/013-sub-pi-index.js).
CREATE INDEX IF NOT EXISTS idx_sub_pi ON sub (pi);

-- 보존 스윕이 한도를 넘긴 컨테이너만 읽는다 (MySQL 은 migrations/027-cnt-over-limit-index.js).
-- 컬럼이 TEXT 라 CAST 해서 수로 견준다. 질의(sql_action.select_over_limit)의 식과 같아야 탄다 — test/sweep-index.
CREATE INDEX IF NOT EXISTS idx_cnt_over_limit ON cnt (
  (case when CAST(cni AS INTEGER) > CAST(mni AS INTEGER) or CAST(cbs AS INTEGER) > CAST(mbs AS INTEGER) then 1 else 0 end)
);

-- ============================================================================
-- 컨테이너 카운터 트리거 (migrations/026-cnt-counter-triggers.js · 029-counter-triggers-unify.js)
--
-- cnt.cni · cbs 를 cin 행이 들어오고 나가는 그 문장 안에서 바꾼다 — 어느 경로로 지워도 맞는다. MySQL 과 같은
-- 모양이다: 넣을 때는 cin 삽입 트리거가 부모 lookup 의 st 와 cni · cbs 를 올리고, 뺄 때는 lookup 삭제 트리거가
-- 지우는 cin 행이 **있을 때만** 내린다(BEFORE 라 FK CASCADE 전에 돈다). cin 없이 lookup 만 들어간 행은 넣을 때
-- 세지 않았으므로 지울 때도 빼지 않는다 — 그래서 트랜잭션 없이도 카운터가 cin 행 수와 같다.
-- 앱은 이력(026 · 029)이 있으면 자기 증감과 st 문장을 하지 않는다(global.cnt_counter_trigger · global.cin_insert_trigger).
-- 두 컬럼과 cin.cs 가 TEXT 라 CAST 해서 수로 셈한다.
--
-- 이 파일은 기동마다 돈다. 옛 DB(026 의 lookup 트리거 둘)는 여기서 바뀐다 — 새 것을 만든 **뒤에** 옛 것을 지운다.
-- 마스터가 워커를 포크하기 전이라 그 사이에 쓰는 주체가 없다. 그 뒤 기동에서는 둘 다 아무 일도 하지 않는다.
-- 옛 DB 에 쌓여 있던 어긋남은 기동 때 정합(reconcile)이 실측으로 맞춘다.
-- 글자는 migrations/029 의 statements('sqlite') 와 같아야 한다(test/counter-triggers-unify).
-- ============================================================================
CREATE TRIGGER IF NOT EXISTS cin_counter_ins AFTER INSERT ON cin FOR EACH ROW
BEGIN
  UPDATE lookup SET st = st + 1
   WHERE ri = NEW.pi AND EXISTS (SELECT 1 FROM cnt WHERE cnt.ri = NEW.pi);
  UPDATE cnt SET cni = CAST(cni AS INTEGER) + 1,
                 cbs = CAST(cbs AS INTEGER) + CAST(NEW.cs AS INTEGER)
   WHERE ri = NEW.pi;
END;
DROP TRIGGER IF EXISTS lookup_cin_counter_ins;

CREATE TRIGGER IF NOT EXISTS cin_counter_del BEFORE DELETE ON lookup FOR EACH ROW WHEN OLD.ty = 4
BEGIN
  UPDATE cnt SET cni = CASE WHEN CAST(cni AS INTEGER) > 0 THEN CAST(cni AS INTEGER) - 1 ELSE 0 END,
                 cbs = CASE WHEN CAST(cbs AS INTEGER) > COALESCE(OLD.cs, 0) THEN CAST(cbs AS INTEGER) - COALESCE(OLD.cs, 0) ELSE 0 END
   WHERE ri = OLD.pi AND EXISTS (SELECT 1 FROM cin WHERE cin.ri = OLD.ri);
END;
DROP TRIGGER IF EXISTS lookup_cin_counter_del;

-- ============================================================================
-- 마이그레이션 이력 (schema_migrations)
--
-- tools/migrate.js 의 ensureTable 이 만드는 것과 같은 표다 — 컬럼을 바꾸면 그쪽도 같이.
--
-- 이 파일은 마이그레이션이 만든 모양을 이미 담고 있으니, 새 DB 는 첫 기동만으로 "전부 적용된
-- 상태" 여야 한다. 그래서 이력도 여기서 적는다. 적지 않으면 기동마다 "적용되지 않은 마이그레이션
-- 3개 — 자동 적용 대상이 아니다" 가 찍히고 migrate --apply 를 한 번 더 쳐야 했다.
--
-- 단, 이 파일은 **기동마다 다시 실행된다.** 옛 DB 에서도 돈다. 그래서 각 행은 그 마이그레이션이
-- 이미 된 상태일 때만 들어간다 — INSERT OR IGNORE 에 그 마이그레이션의 inspect 와 같은 조건을
-- 단다. 조건이 거짓인 옛 DB 에서는 남음 그대로이고 `node tools/migrate.js --apply sqlite` 가 맡는다.
-- 이력이 이미 있으면 조건을 평가하지 않는다(AND 의 왼쪽이 먼저 — SQLite 는 단락 평가한다).
--
-- 규칙: backends 에 sqlite 를 둔 마이그레이션을 더하면 여기 행도 더한다. test/schema-drift.test.js 가
-- 목록을 대조하고, test/sqlite-fresh-ledger.test.js 가 실제 파일로 새 DB·옛 DB 를 본다.
-- ============================================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
  id VARCHAR(160) NOT NULL,
  applied_at VARCHAR(21) NOT NULL,
  duration_ms INTEGER,
  PRIMARY KEY (id)
);

-- 007: acp_audit 표 — 이 파일이 위에서 만든다. 조건 없음.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '007-acp-audit-table', '20260906T000000', NULL;

-- 012: lookup.cs · cnf 가 채워졌다 — 채울 수 있는 cin(cin 행이 있는 lookup ty 4)이 다 채워졌을 때만(migrations/012 의
-- firstUnfilled 와 같은 조건 — cin 없는 고아는 채울 원본이 없어 막지 않는다). 이 이력이 discovery 크기 필터의 스위치다
-- (global.lookup_has_cin_attrs) — MySQL 과 같은 질의를 낸다. 지금 코드로 만든 DB 는 insert_lookup 이 늘 채운다.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '012-lookup-cin-attrs-filled', '20261222T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '012-lookup-cin-attrs-filled')
    AND NOT EXISTS (SELECT 1 FROM lookup r JOIN cin c ON c.ri = r.ri WHERE r.ty = 4 AND r.cs IS NULL);

-- 015: lookup.subl 제거 — 그 컬럼이 없을 때만.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '015-drop-lookup-subl', '20260906T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '015-drop-lookup-subl')
    AND NOT EXISTS (SELECT 1 FROM pragma_table_info('lookup') WHERE name = 'subl');

-- 017: sri 중복 정리 — 중복 묶음이 없을 때만 (migrations/017 의 groups() 와 같은 질의).
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '017-dedupe-lookup-sri', '20260906T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '017-dedupe-lookup-sri')
    AND NOT EXISTS (SELECT 1 FROM lookup GROUP BY sri HAVING count(*) > 1);

-- 020: cin.con_type — 그 컬럼이 있을 때만(옛 DB 는 위의 CREATE TABLE IF NOT EXISTS 가 컬럼을 못 넣는다).
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '020-cin-con-type', '20261210T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '020-cin-con-type')
    AND EXISTS (SELECT 1 FROM pragma_table_info('cin') WHERE name = 'con_type');

-- 022: mgo.dbl → dlb — dlb 가 있을 때만(옛 DB 는 위의 CREATE TABLE IF NOT EXISTS 가 이름을 못 바꾼다.
-- 022 는 autoApply 라 옛 DB 는 첫 기동이 바꾸고 이력을 적는다).
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '022-mgo-rename-dbl-dlb', '20261210T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '022-mgo-rename-dbl-dlb')
    AND EXISTS (SELECT 1 FROM pragma_table_info('mgo') WHERE name = 'dlb');

-- 023: mms 를 Release 3 모양으로 — soid·sid·stid 가 없고 ty 27 행이 없을 때만(migrations/023 의 inspect 와
-- 같은 조건). 옛 DB 는 `node tools/migrate.js --apply sqlite --only 023-mms-release3` 이 맡는다.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '023-mms-release3', '20261215T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '023-mms-release3')
    AND NOT EXISTS (SELECT 1 FROM pragma_table_info('mms') WHERE name IN ('soid', 'sid', 'stid'))
    AND NOT EXISTS (SELECT 1 FROM lookup WHERE ty = 27);

-- 024: Release 3 의 새 속성 컬럼 — 표마다 그 컬럼이 다 있을 때만(옛 DB 는 위의 CREATE TABLE IF NOT EXISTS 가
-- 컬럼을 못 넣는다. 024 는 autoApply 라 옛 DB 는 첫 기동이 더하고 이력을 적는다). 목록은 migrations/024 의 COLUMNS.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '024-release3-attrs', '20261215T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '024-release3-attrs')
    AND (SELECT count(*) FROM pragma_table_info('lookup') WHERE name = 'daci') = 1
    AND (SELECT count(*) FROM pragma_table_info('cb') WHERE name = 'csz') = 1
    AND (SELECT count(*) FROM pragma_table_info('acp') WHERE name IN ('adri', 'apri', 'airi')) = 3
    AND (SELECT count(*) FROM pragma_table_info('ae') WHERE name IN ('esi', 'mei', 'regs', 'trps', 'scp', 'tren', 'ape')) = 7
    AND (SELECT count(*) FROM pragma_table_info('csr') WHERE name IN ('esi', 'trn', 'csz', 'dcse', 'mtcc', 'egid', 'tren', 'ape')) = 8
    AND (SELECT count(*) FROM pragma_table_info('cin') WHERE name = 'conr') = 1
    AND (SELECT count(*) FROM pragma_table_info('lcp') WHERE name IN ('lit', 'gta', 'gec', 'aid', 'rlkl', 'luec')) = 6
    AND (SELECT count(*) FROM pragma_table_info('grp') WHERE name IN ('spty', 'nar')) = 2
    AND (SELECT count(*) FROM pragma_table_info('nod') WHERE name IN ('hael', 'hsl')) = 2
    AND (SELECT count(*) FROM pragma_table_info('smd') WHERE name = 'vlde') = 1
    AND (SELECT count(*) FROM pragma_table_info('fcnt') WHERE name IN ('or', 'nl')) = 2;

-- 025: sub.nct 2 → 1 — nct 2 인 구독이 없을 때만(migrations/025 의 inspect 와 같은 조건). 옛 DB 는 autoApply 라
-- 첫 기동이 바꾸고 이력을 적는다. 이력이 선 뒤 새로 2 로 만든 구독은 OR IGNORE 라 다시 보지 않는다.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '025-sub-nct-all-attributes', '20261216T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '025-sub-nct-all-attributes')
    AND NOT EXISTS (SELECT 1 FROM sub WHERE nct = '2');

-- 026: 컨테이너 카운터 트리거 — 삽입 · 삭제 트리거가 다 있을 때만(위 절이 만든다. 이력이 이 조건으로만 서야 스위치를
-- 믿을 수 있다). 029 가 이름을 바꿨으므로 026 의 이름 둘이나 029 의 이름 둘 중 한 벌이면 된다.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '026-cnt-counter-triggers', '20261217T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '026-cnt-counter-triggers')
    AND ((SELECT count(*) FROM sqlite_master WHERE type = 'trigger'
           AND name IN ('lookup_cin_counter_ins', 'lookup_cin_counter_del')) = 2
      OR (SELECT count(*) FROM sqlite_master WHERE type = 'trigger'
           AND name IN ('cin_counter_ins', 'cin_counter_del')) = 2);

-- 029: 카운터 트리거를 MySQL 과 같은 모양으로 — 029 의 둘이 있고 026 의 둘이 없을 때만(migrations/029 의 inspect 와
-- 같은 조건. 위 절이 바꾼다).
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '029-counter-triggers-unify', '20261221T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '029-counter-triggers-unify')
    AND (SELECT count(*) FROM sqlite_master WHERE type = 'trigger'
          AND name IN ('cin_counter_ins', 'cin_counter_del')) = 2
    AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger'
          AND name IN ('lookup_cin_counter_ins', 'lookup_cin_counter_del'));

-- 032: 휴지통 표 둘은 이 파일이 위에서 만든다. cin 의 외래키 cin_pi 가 없을 때만(migrations/032 의 inspect 와 같은 조건) — 옛 DB 의
-- cin 표에는 남아 있고, 떼는 것은 마이그레이션이 한다.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '032-trash', '20270102T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '032-trash')
    AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cin' AND sql LIKE '%CONSTRAINT cin_pi%');

-- ============================================================================
-- 유일성 — MySQL 과 같은 두 제약 (2026-12-08)
--
--   ae.aei      MySQL aei_UNIQUE. 없으면 같은 AE-ID 로 두 번 등록해도 201 이었다
--               (MySQL 은 409-6). 위반은 "UNIQUE constraint failed: ae.aei" 로 나오고
--               db/errors.isAeiDuplicate 가 409-6 으로 가른다.
--   lookup.sri  MySQL idx_lookup_sri_unique (migrations/019). sri 는 밖으로 나가는 ri 다.
--               select_resource_from_url 의 (sri = ?) 도 이 인덱스를 탄다.
--
-- **이 절은 파일 맨 끝에 있어야 한다.** 옛 개발 DB 에 중복이 있으면 CREATE UNIQUE INDEX 가
-- 실패하고, db.exec 는 실패한 문장에서 멈춘다 — 끝에 두어야 표·이력이 다 만들어진 뒤에 멈춘다.
-- 기동은 계속된다(sqlite.js 가 원인과 할 일을 한 줄 더 찍는다). 중복을 지우면 다음 기동에
-- 만들어진다: sri 는 `node tools/migrate.js --apply sqlite --only 017-dedupe-lookup-sri`,
-- aei 는 손으로.
--
-- 비유일 idx_lookup_sri 는 UNIQUE 가 선 뒤에만 지운다 — 실패한 DB 에서는 남아 조회를 받친다.
-- ============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_ae_aei_unique ON ae (aei);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lookup_sri_unique ON lookup (sri);
DROP INDEX IF EXISTS idx_lookup_sri;
