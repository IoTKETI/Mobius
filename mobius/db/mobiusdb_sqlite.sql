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
  -- Copies of the CIN's contentSize / contentInfo, read by discovery's sza / szb / cty (see the same columns in mobius/db/mobiusdb.sql).
  --
  -- NULL means unknown: not a CIN, or not yet backfilled. 0 would be indistinguishable from a real CIN with an empty body.
  --
  -- MySQL uses int / varchar(45). SQLite is type-affine, so INTEGER / TEXT, and the facade wraps comparisons in a CAST via numericExpr (mobius/db/sqlite.js).
  cs INTEGER,
  cnf TEXT
);

-- acp (Access Control Policy)
CREATE TABLE IF NOT EXISTS acp (
  ri TEXT PRIMARY KEY,
  pv TEXT NOT NULL,
  pvs TEXT NOT NULL,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- acp_audit: change history of ACPs and acpi. No FK to lookup, so the history survives the resource's deletion.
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

-- cin (ContentInstance)
CREATE TABLE IF NOT EXISTS cin (
  ri TEXT PRIMARY KEY,
  pi TEXT NOT NULL,
  cr TEXT NOT NULL,
  cnf TEXT NOT NULL,
  cs TEXT NOT NULL,
  "or" TEXT NOT NULL,
  con TEXT NOT NULL,
  -- Type letter of con (s, n, b, j). NULL for rows stored before this column. mobius/con_value.js
  con_type TEXT,
  CONSTRAINT cin_ri FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE,
  CONSTRAINT cin_pi FOREIGN KEY (pi) REFERENCES cnt(ri) ON DELETE CASCADE
);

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
-- Body tables of the remaining resource types
--
-- Column names and NOT NULL follow the same tables in mobiusdb.sql. sql_action's BODY_TABLES and BODY_UPDATES send the same statements to both backends, so a missing column would make that type's CREATE fail on SQLite only. Every column is TEXT, as SQLite is TEXT-affine (the same as cnt and sub).
--
-- An existing DB gets these tables at its next boot: this file runs at every boot with IF NOT EXISTS. The legacy `sri` table of mobiusdb.sql is not created; no type uses it.
-- ============================================================================

-- grp (group, ty 9). mid and macp are JSON array strings.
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
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- mgo (mgmtObj, ty 13), shared by fwr, bat, dvi, dvc and rbo. type_resolver rejects mgmtObj creation with 400 on both backends, so no rows arrive for now.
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
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- csr (remoteCSE, ty 16). poa and srv are JSON array strings.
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
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- smd (semanticDescriptor, ty 24). "or" is quoted because it is an SQLite keyword (as in ae and cnt).
CREATE TABLE IF NOT EXISTS smd (
  ri TEXT PRIMARY KEY,
  cr TEXT DEFAULT NULL,
  dsp TEXT,
  "or" TEXT,
  soe TEXT DEFAULT NULL,
  rels TEXT DEFAULT NULL,
  dcrp TEXT,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- mms (multimediaSession, ty 27)
CREATE TABLE IF NOT EXISTS mms (
  ri TEXT PRIMARY KEY,
  sid TEXT DEFAULT NULL,
  soid TEXT DEFAULT NULL,
  stid TEXT DEFAULT NULL,
  asd TEXT DEFAULT NULL,
  osd TEXT DEFAULT NULL,
  sst TEXT DEFAULT NULL,
  cr TEXT DEFAULT NULL,
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- fcnt (flexContainer, ty 28). The eight hd_* moduleclasses (91-98) share this table; each fills its own attribute columns (lock, lvl, curT0 ...) and leaves the rest NULL.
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
  FOREIGN KEY (ri) REFERENCES lookup(ri) ON DELETE CASCADE
);

-- ============================================================================
-- Indexes
--
-- The CREATE INDEX statements run at every boot (IF NOT EXISTS), so an existing DB gets the indexes at its next boot.
-- ============================================================================

-- Base of every query that finds children by parent. ct and ri are included so the ORDER BY of la/ol and delete_oldest need no sort.
CREATE INDEX IF NOT EXISTS idx_lookup_pi_ty_ct ON lookup (pi, ty, ct, ri);

-- The discovery skeleton recursion uses idx_lookup_pi_ty_ct. MySQL has a separate not_cin virtual column with a (pi, not_cin) index (migrations/004) because its recursive CTE cannot use range access; SQLite has no INVISIBLE column (it would leak into `select *`) and filters ty <> 4 instead. The facade provides the per-backend predicate (notCinPredicate in mobius/db/sqlite.js).

-- The sri index is at the end of this file, as UNIQUE (the reason is given there).

-- Expired resource lookup.
CREATE INDEX IF NOT EXISTS idx_lookup_et ON lookup (et);

-- Queries that aggregate cin by parent (counter reconciliation, delete_oldest). cs is included so sum(cs) is answered from the index alone.
CREATE INDEX IF NOT EXISTS idx_cin_pi ON cin (pi, ri, cs);

-- Source of notification routing: sgn.check reads `sub where pi = ?` on every write (MySQL: migrations/013-sub-pi-index.js).
CREATE INDEX IF NOT EXISTS idx_sub_pi ON sub (pi);

-- ============================================================================
-- Migration ledger (schema_migrations)
--
-- The same table tools/migrate.js ensureTable creates; change both together.
--
-- This file already contains the shape the migrations produce, so a new DB must be 'fully applied' after its first boot, and the ledger rows are written here as well.
--
-- This file runs at every boot, on old DBs too, so each row is inserted only when that migration's state is already present: the INSERT OR IGNORE carries the same condition as the migration's inspect. On an old DB where the condition is false the migration stays pending and `node tools/migrate.js --apply sqlite` handles it. When the row already exists the condition is not evaluated (the left side of AND comes first; SQLite short-circuits).
--
-- Rule: when adding a migration whose backends include sqlite, add a row here. test/schema-drift.test.js compares the list and test/sqlite-fresh-ledger.test.js runs the file against a new and an old DB.
-- ============================================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
  id VARCHAR(160) NOT NULL,
  applied_at VARCHAR(21) NOT NULL,
  duration_ms INTEGER,
  PRIMARY KEY (id)
);

-- 007: acp_audit table, created above in this file. No condition.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '007-acp-audit-table', '20260906T000000', NULL;

-- 015: drop lookup.subl; only when the column is absent.
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '015-drop-lookup-subl', '20260906T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '015-drop-lookup-subl')
    AND NOT EXISTS (SELECT 1 FROM pragma_table_info('lookup') WHERE name = 'subl');

-- 017: sri dedupe; only when there are no duplicate groups (the same query as groups() in migrations/017).
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '017-dedupe-lookup-sri', '20260906T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '017-dedupe-lookup-sri')
    AND NOT EXISTS (SELECT 1 FROM lookup GROUP BY sri HAVING count(*) > 1);

-- 020: cin.con_type, recorded only when the column exists (CREATE TABLE IF NOT EXISTS cannot add it to an old DB).
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '020-cin-con-type', '20261210T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '020-cin-con-type')
    AND EXISTS (SELECT 1 FROM pragma_table_info('cin') WHERE name = 'con_type');

-- 022: mgo.dbl renamed to dlb, recorded only when dlb exists (CREATE TABLE IF NOT EXISTS cannot rename the column of an old DB).
INSERT OR IGNORE INTO schema_migrations (id, applied_at, duration_ms)
  SELECT '022-mgo-rename-dbl-dlb', '20261210T000000', NULL
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = '022-mgo-rename-dbl-dlb')
    AND EXISTS (SELECT 1 FROM pragma_table_info('mgo') WHERE name = 'dlb');

-- ============================================================================
-- Uniqueness: the same two constraints as MySQL
--
--   ae.aei      MySQL aei_UNIQUE. A violation reads "UNIQUE constraint failed: ae.aei";
--               db/errors.isAeiDuplicate maps it to 409-6.
--   lookup.sri  MySQL idx_lookup_sri_unique. sri is the ri exposed to clients;
--               select_resource_from_url's (sri = ?) uses this index.
--
-- This section must stay at the end of the file. If an old DB has duplicate rows, CREATE UNIQUE INDEX fails and db.exec stops at that statement; at the end, every table and history row already exists. Start-up continues (sqlite.js logs the cause and the fix). Once the duplicates are removed, the indexes are created at the next boot.
--
-- The non-unique idx_lookup_sri is dropped only after the UNIQUE index exists, so a DB where it failed keeps it for lookups.
-- ============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_ae_aei_unique ON ae (aei);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lookup_sri_unique ON lookup (sri);
DROP INDEX IF EXISTS idx_lookup_sri;
