-- MySQL dump 10.13  Distrib 8.0.22, for Win64 (x86_64)
--
-- Host: localhost    Database: mobiusdb
-- ------------------------------------------------------
-- Server version	8.0.22

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!50503 SET NAMES utf8 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

--
-- Table structure for table `acp`
--

DROP TABLE IF EXISTS `acp`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `acp` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `pv` longtext NOT NULL,
  `pvs` longtext NOT NULL,
  `adri` text,
  `apri` text,
  `airi` text,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  CONSTRAINT `acp_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `acp_audit`
--
-- ACP 와 acpi 변경 이력. acp 테이블에 cr 컬럼이 없어 "누가 만들었는가" 를
-- 답할 다른 근거가 없고, acpi 를 바꾸면 옛 값이 사라져 되돌릴 수도 없다.
-- lookup 에 FK 를 걸지 않는다 — 리소스를 지운 뒤에도 이력은 남아야 한다.
-- 마이그레이션: migrations/007-acp-audit-table.js · origin 을 text 로 021-acp-audit-origin-text.js
-- (origin 은 바꾼 요청의 X-M2M-Origin — varchar(45) 면 긴 originator 의 이력이 STRICT 에 거부돼 빠진다)
--

DROP TABLE IF EXISTS `acp_audit`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `acp_audit` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `ts` varchar(21) NOT NULL,
  `op` varchar(16) NOT NULL,
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `ty` int unsigned NOT NULL,
  `origin` text,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL,
  `before_val` text,
  `after_val` text,
  PRIMARY KEY (`id`),
  KEY `idx_acp_audit_ri` (`ri`),
  KEY `idx_acp_audit_ts` (`ts`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for tables `console_account` · `console_ae_link` · `console_link_request` · `console_log`
--
-- 콘솔 포털의 계정 · AE 연결 · 연결 요청 · 기록. 외래키를 두지 않는다 — 계정을 지워도 기록은 남는다.
-- 마이그레이션: migrations/030-console-accounts.js
--

DROP TABLE IF EXISTS `console_account`;
CREATE TABLE `console_account` (
  `aid` int unsigned NOT NULL AUTO_INCREMENT,
  `login` varchar(32) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `pw_hash` varchar(200) NOT NULL,
  `role` varchar(8) NOT NULL,
  `status` varchar(12) NOT NULL,
  `must_change` tinyint NOT NULL DEFAULT 0,
  `ae_quota` int unsigned NOT NULL DEFAULT 20,
  `created_at` varchar(15) NOT NULL,
  `last_login` varchar(15) DEFAULT NULL,
  PRIMARY KEY (`aid`),
  UNIQUE KEY `idx_console_account_login` (`login`),
  KEY `idx_console_account_role_status` (`role`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

DROP TABLE IF EXISTS `console_ae_link`;
CREATE TABLE `console_ae_link` (
  `aei` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `aid` int unsigned NOT NULL,
  `via` varchar(8) NOT NULL,
  `linked_at` varchar(15) NOT NULL,
  PRIMARY KEY (`aei`),
  KEY `idx_console_ae_link_aid` (`aid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

DROP TABLE IF EXISTS `console_link_request`;
CREATE TABLE `console_link_request` (
  `rid` int unsigned NOT NULL AUTO_INCREMENT,
  `aid` int unsigned NOT NULL,
  `aei` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `memo` varchar(500) NOT NULL DEFAULT '',
  `status` varchar(10) NOT NULL,
  `requested_at` varchar(15) NOT NULL,
  `decided_at` varchar(15) DEFAULT NULL,
  `decided_by` int unsigned DEFAULT NULL,
  PRIMARY KEY (`rid`),
  KEY `idx_console_link_request_status` (`status`,`rid`),
  KEY `idx_console_link_request_aei` (`aei`,`status`),
  KEY `idx_console_link_request_aid` (`aid`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

DROP TABLE IF EXISTS `console_log`;
CREATE TABLE `console_log` (
  `lid` bigint unsigned NOT NULL AUTO_INCREMENT,
  `at` varchar(15) NOT NULL,
  `aid` int unsigned DEFAULT NULL,
  `login` varchar(32) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `role` varchar(8) NOT NULL,
  `action` varchar(40) NOT NULL,
  `target` varchar(400) NOT NULL DEFAULT '',
  `result` varchar(20) NOT NULL,
  PRIMARY KEY (`lid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;

--
-- Table structure for table `ae`
--

DROP TABLE IF EXISTS `ae`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `ae` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `apn` varchar(45) NOT NULL,
  `api` varchar(45) NOT NULL,
  `aei` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `poa` varchar(200) NOT NULL,
  `or` varchar(45) NOT NULL,
  `rr` varchar(45) NOT NULL,
  `nl` varchar(45) NOT NULL,
  `csz` varchar(45) DEFAULT NULL,
  `srv` varchar(45) DEFAULT NULL,
  -- Release 3 의 선택 속성(마이그레이션 024) — 저장하고 돌려주기만 한다. 목록·복합형은 JSON
  `esi` text,
  `mei` text,
  `regs` varchar(45) DEFAULT NULL,
  `trps` varchar(45) DEFAULT NULL,
  `scp` text,
  `tren` varchar(45) DEFAULT NULL,
  `ape` text,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `path_UNIQUE` (`ri`),
  UNIQUE KEY `aei_UNIQUE` (`aei`),
  CONSTRAINT `ae_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `cb`
--

DROP TABLE IF EXISTS `cb`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `cb` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `cst` varchar(45) NOT NULL,
  `csi` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `srt` varchar(255) NOT NULL,
  `poa` varchar(200) NOT NULL,
  `nl` varchar(45) NOT NULL,
  `ncp` varchar(45) NOT NULL,
  `srv` varchar(45) DEFAULT NULL,
  -- supportedContentSerializations — CSE 가 채운다(["application/json"], mobius/cb.js, 마이그레이션 024)
  `csz` text,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `path_UNIQUE` (`ri`),
  CONSTRAINT `cb_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `cin`
--

DROP TABLE IF EXISTS `cin`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `cin` (
  `pi` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `cs` int NOT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `cnf` varchar(45) NOT NULL,
  `or` varchar(45) NOT NULL,
  `con` longtext NOT NULL,
  -- con 의 타입 한 글자(s 문자열 · n 숫자 · b 불리언 · j JSON). NULL 은 020 전에 만든 행 —
  -- 지금까지처럼 읽는다. mobius/con_value.js · migrations/020-cin-con-type.js
  `con_type` char(1) DEFAULT NULL,
  -- contentRef(Release 3, 마이그레이션 024) — JSON
  `conr` text,
  PRIMARY KEY (`ri`,`pi`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  KEY `cin_ri_idx` (`pi`,`ri`,`cs`),
  CONSTRAINT `cin_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `cnt`
--

DROP TABLE IF EXISTS `cnt`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `cnt` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `mni` bigint unsigned NOT NULL,
  `mbs` bigint unsigned NOT NULL,
  `mia` int unsigned NOT NULL,
  `cni` bigint unsigned NOT NULL,
  `cbs` bigint unsigned NOT NULL,
  `li` varchar(45) NOT NULL,
  `or` varchar(45) NOT NULL,
  `disr` varchar(45) DEFAULT NULL,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `resourceid_UNIQUE` (`ri`),
  KEY `idx_cnt_over_limit` (((case when ((`cni` > `mni`) or (`cbs` > `mbs`)) then 1 else 0 end))),
  CONSTRAINT `cnt_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `cnt_hide`
-- (migrations/031-cnt-hide.js — 한도 밖으로 숨긴 cin 의 경계, 컨테이너마다 한 행)
--

DROP TABLE IF EXISTS `cnt_hide`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `cnt_hide` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `ct` varchar(21) NOT NULL,
  `cri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `hn` bigint unsigned NOT NULL,
  `hb` bigint unsigned NOT NULL,
  PRIMARY KEY (`ri`),
  CONSTRAINT `cnt_hide_ri` FOREIGN KEY (`ri`) REFERENCES `cnt` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `trash` · `trash_cnt`
-- (migrations/032-trash.js — 삭제 휴지통. 지운 리소스 하나에 trash 한 행, 그 아래 컨테이너가 두고 간 cin 은 경로마다 trash_cnt 한 행)
--

DROP TABLE IF EXISTS `trash`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `trash` (
  `tid` bigint unsigned NOT NULL AUTO_INCREMENT,
  `path` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `pi` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `ty` int unsigned NOT NULL,
  `fr` text,
  `dt` varchar(15) NOT NULL,
  `due` varchar(15) NOT NULL,
  `state` varchar(8) NOT NULL,
  `n` int unsigned NOT NULL,
  PRIMARY KEY (`tid`),
  KEY `idx_trash_state_due` (`state`,`due`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

DROP TABLE IF EXISTS `trash_cnt`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `trash_cnt` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `tid` bigint unsigned NOT NULL,
  `cni` bigint unsigned NOT NULL,
  `cbs` bigint unsigned NOT NULL,
  PRIMARY KEY (`ri`),
  KEY `idx_trash_cnt_tid` (`tid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `csr`
--

DROP TABLE IF EXISTS `csr`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `csr` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `cst` varchar(45) NOT NULL,
  `poa` varchar(200) NOT NULL,
  `cb` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `csi` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `mei` varchar(45) NOT NULL,
  `tri` varchar(45) NOT NULL,
  `rr` varchar(45) NOT NULL,
  `nl` varchar(45) NOT NULL,
  `srv` varchar(45) DEFAULT NULL,
  -- Release 3 의 선택 속성(마이그레이션 024) — 저장하고 돌려주기만 한다. 목록·복합형은 JSON
  `esi` text,
  `trn` varchar(45) DEFAULT NULL,
  `csz` text,
  `dcse` text,
  `mtcc` varchar(45) DEFAULT NULL,
  `egid` text,
  `tren` varchar(45) DEFAULT NULL,
  `ape` text,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  KEY `csr_ri_idx` (`ri`),
  CONSTRAINT `csr_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Temporary view structure for view `cur_info`
--

DROP TABLE IF EXISTS `cur_info`;
/*!50001 DROP VIEW IF EXISTS `cur_info`*/;
SET @saved_cs_client     = @@character_set_client;
/*!50503 SET character_set_client = utf8mb4 */;
/*!50001 CREATE VIEW `cur_info` AS SELECT 
 1 AS `count(*)`,
 1 AS `sum(cs)`*/;
SET character_set_client = @saved_cs_client;

--
-- Temporary view structure for view `cur_info2`
--

DROP TABLE IF EXISTS `cur_info2`;
/*!50001 DROP VIEW IF EXISTS `cur_info2`*/;
SET @saved_cs_client     = @@character_set_client;
/*!50503 SET character_set_client = utf8mb4 */;
/*!50001 CREATE VIEW `cur_info2` AS SELECT 
 1 AS `count(*)`,
 1 AS `sum(cs)`*/;
SET character_set_client = @saved_cs_client;

--
-- Temporary view structure for view `cur_info3`
--

DROP TABLE IF EXISTS `cur_info3`;
/*!50001 DROP VIEW IF EXISTS `cur_info3`*/;
SET @saved_cs_client     = @@character_set_client;
/*!50503 SET character_set_client = utf8mb4 */;
/*!50001 CREATE VIEW `cur_info3` AS SELECT 
 1 AS `count(*)`*/;
SET character_set_client = @saved_cs_client;

--
-- Table structure for table `fcnt`
--

DROP TABLE IF EXISTS `fcnt`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `fcnt` (
  `ri` varchar(200) COLLATE utf8_bin NOT NULL,
  `cnd` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `lock` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `lvl` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `curT0` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `colSn` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `powerSe` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `sus` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `red` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `green` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `blue` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `brigs` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  `cr` varchar(45) COLLATE utf8_bin DEFAULT NULL,
  -- creator 옆의 originator · nodeLink(Release 3, 마이그레이션 024)
  `or` text,
  `nl` text,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  CONSTRAINT `fcnt_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_bin COMMENT='	';
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `grp`
--

DROP TABLE IF EXISTS `grp`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `grp` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `mt` varchar(45) NOT NULL,
  `cnm` varchar(45) NOT NULL,
  `mnm` varchar(45) NOT NULL,
  `mid` mediumtext NOT NULL,
  `macp` mediumtext NOT NULL,
  `mtv` varchar(45) NOT NULL,
  `csy` varchar(45) NOT NULL,
  `gn` varchar(45) NOT NULL,
  -- specializationType · notifyAggregation(Release 3, 마이그레이션 024) — JSON
  `spty` text,
  `nar` text,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  CONSTRAINT `grp_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `hit`
--

DROP TABLE IF EXISTS `hit`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `hit` (
  `ct` varchar(15) NOT NULL,
  `http` int DEFAULT NULL,
  `mqtt` int DEFAULT NULL,
  `coap` int DEFAULT NULL,
  `ws` int DEFAULT NULL,
  PRIMARY KEY (`ct`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `lcp`
--

DROP TABLE IF EXISTS `lcp`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `lcp` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `los` varchar(45) NOT NULL,
  `lou` varchar(45) NOT NULL,
  `lot` varchar(45) NOT NULL,
  `lor` varchar(45) NOT NULL,
  `loi` varchar(45) NOT NULL,
  `lon` varchar(45) NOT NULL,
  `lost` varchar(45) NOT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  -- Release 3 의 선택 속성(마이그레이션 024) — gta 는 JSON
  `lit` varchar(45) DEFAULT NULL,
  `gta` text,
  `gec` varchar(45) DEFAULT NULL,
  `aid` text,
  `rlkl` varchar(45) DEFAULT NULL,
  `luec` varchar(45) DEFAULT NULL,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  CONSTRAINT `lcp_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `lookup`
--

DROP TABLE IF EXISTS `lookup`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `lookup` (
  -- pi · sri · spi 는 ri 와 같이 utf8_bin 이다 (2026-09-06, 마이그레이션 018). 식별자는
  -- 바이트 그대로 비교한다 — general_ci 였을 때 `pi = ri` 조인마다 콜레이션 변환이 끼었고,
  -- /Mobius/Abc 와 /Mobius/abc 가 따로 생기는데 자식 조회는 한 부모로 봤다. cin.pi · sub.pi 도 같다.
  -- rn · lbl 은 discovery 필터 의미가 걸려 있어 일부러 general_ci 로 둔다.
  `pi` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `ty` int unsigned NOT NULL,
  `ct` varchar(21) NOT NULL,
  `st` int unsigned NOT NULL,
  `rn` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `lt` varchar(45) NOT NULL,
  `et` varchar(45) NOT NULL,
  `acpi` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `lbl` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `at` varchar(45) NOT NULL,
  `aa` varchar(45) NOT NULL,
  `sri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `spi` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  -- CIN 의 contentSize / contentInfo 사본. discovery 의 sza / szb / cty 가 본다.
  --
  -- ── 왜 여기에 두 벌로 두는가 ──────────────────────────────────────────
  -- 원본은 cin 에 있다. 그런데 discovery 는 lookup 인덱스를 훑으면서 거르는데,
  -- 이 두 값만 다른 테이블에 있어서 후보마다 cin 을 한 번씩 찾아가야 했다.
  -- cin 은 249GB 이고 PRIMARY 가 곧 행이라, 한 건 확인하려고 평균 1.7KB 를
  -- 읽는다. 배포 실측으로 그 차이가 3배다 (limit 5만: 조인 193ms / 여기 65ms).
  --
  -- 같은 문제를 ct 로 한 번 풀었다. /la(배포 트래픽의 28%, 1,318만 건)가
  -- filesort 로 30초를 넘기던 것을 ct 를 인덱스에 넣어 해결했다. 이것은
  -- 그 처방을 sza / szb / cty 에 적용한 것이다.
  --
  -- ── NULL 을 허용하는 이유 ────────────────────────────────────────────
  -- 두 가지를 구분해야 한다.
  --   CIN 이 아니다        contentSize 라는 개념이 없다 → NULL 이 맞다
  --   아직 백필 안 됐다    값을 모른다 → NULL 이라야 "모른다" 를 표현한다
  -- 기본값 0 으로 두면 cs=0 인 진짜 CIN(빈 본문)과 구분이 안 되고,
  -- 백필 중인 행이 "크기 0" 인 척해서 조용히 틀린 답을 만든다.
  --
  -- **백필이 끝나기 전에는 읽기 경로가 이 컬럼을 쓰면 안 된다.**
  -- migrations/012 가 끝나야 discovery 가 여기를 본다.
  `cs` int DEFAULT NULL,
  `cnf` varchar(45) DEFAULT NULL,
  -- discovery 골격 재귀용. "CIN(ty=4) 이 아니다" 를 등치로 물을 수 있게 한다.
  -- MySQL 의 재귀 CTE 안에서는 ref(등치) 접근만 되고 range 가 안 되기 때문에
  -- ty <> 4 를 그대로 쓰면 인덱스가 pi 까지만 잡히고 나머지는 필터로 밀린다
  -- (배포 서버 실측 125,385ms). VIRTUAL 이라 행을 차지하지 않는다.
  -- INVISIBLE 이 필수다 — 안 그러면 `select *` 로 읽는 리소스 조회 응답에
  -- not_cin 이 그대로 실려 나간다 (배포 서버에서 실제로 한 번 샜다).
  `not_cin` tinyint unsigned GENERATED ALWAYS AS (`ty` <> 4) VIRTUAL INVISIBLE,
  -- dynamicAuthorizationConsultationIDs(Release 3, 마이그레이션 024) — acpi 를 가진 모든 타입. JSON,
  -- 저장하고 돌려주기만 한다(동적 권한 평가는 없다)
  `daci` text,
  PRIMARY KEY (`pi`,`ri`,`ty`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  KEY `idx_lookup_ty` (`ty`) USING BTREE,
  -- idx_lookup_ct (ct) 는 뺐다. lookup 을 ct 로 거르거나 정렬하는 질의는
  -- 전부 pi(대개 ty 까지)와 함께라 idx_lookup_pi_ty_ct 가 처리한다.
  -- 배포 서버 실측(2026-08-29, 40.6시간): 읽기 0회 / 15.6GB.
  -- 기존 DB 는 migrations/005(INVISIBLE) -> 006(DROP) 으로 맞춘다.
  -- sri 는 밖으로 나가는 ri(resourceID)라 유일해야 한다 (마이그레이션 019, 2026-09-06).
  -- 옛 생성기가 워커끼리 겹쳐 비유일 인덱스로는 막지 못했다.
  UNIQUE KEY `idx_lookup_sri_unique` (`sri`),
  KEY `idx_lookup_pi_ty_ct` (`pi`,`ty`,`ct`),
  KEY `idx_lookup_pi_notcin` (`pi`,`not_cin`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `mgo`
--
-- dvi 의 deviceLabel 은 `dlb`(규격 약칭) — 오타 `dbl` 이었다. 마이그레이션: migrations/022-mgo-rename-dbl-dlb.js
--

DROP TABLE IF EXISTS `mgo`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `mgo` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `mgd` varchar(45) DEFAULT NULL,
  `objs` varchar(45) DEFAULT NULL,
  `obps` varchar(45) DEFAULT NULL,
  `dc` varchar(45) DEFAULT NULL,
  `vr` varchar(45) DEFAULT NULL,
  `fwnnam` varchar(45) DEFAULT NULL,
  `url` varchar(45) DEFAULT NULL,
  `ud` varchar(45) DEFAULT NULL,
  `uds` varchar(45) DEFAULT NULL,
  `btl` varchar(45) DEFAULT NULL,
  `bts` varchar(45) DEFAULT NULL,
  `dlb` varchar(45) DEFAULT NULL,
  `man` varchar(45) DEFAULT NULL,
  `mod` varchar(45) DEFAULT NULL,
  `dty` varchar(45) DEFAULT NULL,
  `fwv` varchar(45) DEFAULT NULL,
  `swv` varchar(45) DEFAULT NULL,
  `hwv` varchar(45) DEFAULT NULL,
  `can` varchar(45) DEFAULT NULL,
  `att` varchar(45) DEFAULT NULL,
  `cas` varchar(45) DEFAULT NULL,
  `cus` varchar(45) DEFAULT NULL,
  `ena` varchar(45) DEFAULT NULL,
  `dis` varchar(45) DEFAULT NULL,
  `rbo` varchar(45) DEFAULT NULL,
  `far` varchar(45) DEFAULT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  CONSTRAINT `mgo_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `mms`
--
-- multimediaSession — Release 3 의 리소스 타입 46(TS-0004 7.4.56). osd·asd 는 SDP 문자열의 목록을
-- JSON 으로 둔다. 옛 모양(ty 27 · sid · soid · stid · varchar(45))은 migrations/023 이 옮긴다.
--

DROP TABLE IF EXISTS `mms`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `mms` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `soi` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL,
  `asd` text,
  `osd` text,
  `sst` varchar(45) DEFAULT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  CONSTRAINT `mms_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `nod`
--

DROP TABLE IF EXISTS `nod`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `nod` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `ni` varchar(45) NOT NULL,
  `hcl` varchar(45) DEFAULT NULL,
  `mgca` varchar(45) DEFAULT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL,
  -- hostedAELinks · hostedServiceLinks(Release 3, 마이그레이션 024) — JSON
  `hael` text,
  `hsl` text,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  CONSTRAINT `nod_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- req(ty=17, <request>) 테이블은 걷어냈다.
--
-- 논블로킹 요청(rt=1/2)의 임시 기록이었는데, 논블로킹이 절반만 구현돼 있어
-- (req 를 만들고 202 를 주지만 정작 연산은 수행하지 않았다) 지원하지 않기로
-- 했다. 만드는 경로가 없어져 이 테이블에는 새 행이 들어오지 않는다.
--
-- 기존 배포는 migrations/003-drop-req-table.js 로 정리한다.
-- 테이블 구조가 필요하면 이 파일의 git 이력에 있다.
--

--
-- Table structure for table `schema_migrations`
--
-- 마이그레이션 이력. tools/migrate.js 의 ensureTable 이 같은 표를 만든다 — 컬럼을 바꾸면 그쪽도 같이.
--
-- 이 파일은 마이그레이션이 만든 모양을 이미 담고 있다(test/schema-drift.test.js 가 대조한다). 그러니
-- 새 설치는 import 만으로 "전부 적용된 상태" 여야 하고, 그러려면 이력도 파일이 적어야 한다. 적지
-- 않으면 012 같은 데이터 스위치가 꺼진 채 뜨고(mobius/db_bootstrap.js 의 readDataSwitches 가 이 표를
-- 본다), 기동마다 "적용되지 않은 마이그레이션 N개" 가 찍히며, 설치 절차에 `migrate --apply` 가 한 줄
-- 더 붙는다. 2026-09-06 까지 실제로 그렇게 적혀 있었다.
--
-- 규칙: 마이그레이션을 더하면 (1) 그 결과 모양을 이 파일에 반영하고 (2) 아래 INSERT 에 id 를 더한다.
-- 예외는 010 하나 — SET PERSIST 는 서버 설정이라 덤프가 담을 수 없다. autoApply 라 첫 기동이 한다.
-- test/schema-drift.test.js 가 migrations/ 와 이 목록을 대조하고, test/mysql/schema-fresh.test.js 가
-- 실제로 깔아 남은 것이 010 뿐임을 본다.
--
-- applied_at 은 이 파일에 그 이력이 들어간 날이다(러너가 적는 꼴 그대로). duration_ms 가 NULL 인 것은
-- 돌린 적이 없다는 뜻이다 — 파일이 이미 그 모양이었다.
--

DROP TABLE IF EXISTS `schema_migrations`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `schema_migrations` (
  `id` varchar(160) NOT NULL,
  `applied_at` varchar(21) NOT NULL,
  `duration_ms` int DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

INSERT INTO `schema_migrations` (`id`, `applied_at`, `duration_ms`) VALUES
('001-lookup-pi-ty-ct-index', '20260906T000000', NULL),
('002-drop-lookup-pi-index', '20260906T000000', NULL),
('003-drop-req-table', '20260906T000000', NULL),
('004-lookup-pi-notcin-index', '20260906T000000', NULL),
('005-lookup-ct-index-invisible', '20260906T000000', NULL),
('006-drop-lookup-ct-index', '20260906T000000', NULL),
('007-acp-audit-table', '20260906T000000', NULL),
('008-drop-tm-tr-tables', '20260906T000000', NULL),
('009-widen-cb-srt', '20260906T000000', NULL),
('011-lookup-cin-attrs', '20260906T000000', NULL),
('012-lookup-cin-attrs-filled', '20260906T000000', NULL),
('013-sub-pi-index', '20260906T000000', NULL),
('014-sub-widen-nu-enc', '20260906T000000', NULL),
('015-drop-lookup-subl', '20260906T000000', NULL),
('016-drop-orphan-csr-lookup', '20260906T000000', NULL),
('017-dedupe-lookup-sri', '20260906T000000', NULL),
('018-id-columns-collation-bin', '20260906T000000', NULL),
('019-lookup-sri-unique', '20260906T000000', NULL),
('020-cin-con-type', '20261210T000000', NULL),
('021-acp-audit-origin-text', '20261210T000000', NULL),
('022-mgo-rename-dbl-dlb', '20261210T000000', NULL),
('023-mms-release3', '20261215T000000', NULL),
('024-release3-attrs', '20261215T000000', NULL),
('025-sub-nct-all-attributes', '20261216T000000', NULL),
('026-cnt-counter-triggers', '20261217T000000', NULL),
('027-cnt-over-limit-index', '20261219T000000', NULL),
('028-cin-counter-trigger', '20261221T000000', NULL),
('029-counter-triggers-unify', '20261221T000000', NULL),
('030-console-accounts', '20261223T000000', NULL),
('031-cnt-hide', '20261224T000000', NULL),
('032-trash', '20270102T000000', NULL);

--
-- Table structure for table `smd`
--

DROP TABLE IF EXISTS `smd`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `smd` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL,
  `dsp` longtext,
  `or` mediumtext,
  `soe` varchar(200) DEFAULT NULL,
  `rels` varchar(400) DEFAULT NULL,
  `dcrp` longtext,
  -- validationEnable(Release 3, 마이그레이션 024)
  `vlde` varchar(45) DEFAULT NULL,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  CONSTRAINT `sd_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `sri`
--

DROP TABLE IF EXISTS `sri`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `sri` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `sri` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  PRIMARY KEY (`ri`,`sri`),
  UNIQUE KEY `ri_UNIQUE` (`ri`),
  KEY `idx_sri_sri` (`sri`),
  CONSTRAINT `sri_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `sub`
--

DROP TABLE IF EXISTS `sub`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `sub` (
  `ri` varchar(200) CHARACTER SET utf8 COLLATE utf8_bin NOT NULL,
  `pi` varchar(400) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL,
  `enc` text,
  `exc` varchar(45) DEFAULT NULL,
  `nu` text,
  `gpi` varchar(45) DEFAULT NULL,
  `nfu` varchar(45) DEFAULT NULL,
  `bn` varchar(45) DEFAULT NULL,
  `rl` varchar(45) DEFAULT NULL,
  `psn` varchar(45) DEFAULT NULL,
  `pn` varchar(45) DEFAULT NULL,
  `nsp` varchar(45) DEFAULT NULL,
  `ln` varchar(45) DEFAULT NULL,
  `nct` varchar(45) DEFAULT NULL,
  `nec` varchar(45) DEFAULT NULL,
  `cr` varchar(45) CHARACTER SET utf8 COLLATE utf8_bin DEFAULT NULL,
  `su` varchar(45) DEFAULT NULL,
  PRIMARY KEY (`ri`),
  UNIQUE KEY `resourceid_UNIQUE` (`ri`),
  KEY `idx_sub_pi` (`pi`),
  CONSTRAINT `sub_ri` FOREIGN KEY (`ri`) REFERENCES `lookup` (`ri`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- tm(ty=38, <transactionMgmt>) / tr(ty=39, <transaction>) 테이블은 걷어냈다.
--
-- oneM2M 의 분산 트랜잭션(2단계 커밋)이었다. tm 이 조정자로 rqps 의 요청들을
-- LOCK -> EXECUTE -> COMMIT 순서로 진행시키고, 대상마다 tr 이 붙는 구조다.
--
-- 쓰는 배포가 없고, 실제로 동작한 적도 없다 — tr 의 trsp_action 은 xml 분기가
-- 항상 던지고 cbor 분기는 비어 있어 콜백이 사라졌으며, 로컬에서 tm 을 만들면
-- 하위 요청이 나가고도 완결되지 않고 400-37 로 끝났다.
--
-- 걷어내면서 모든 CRUD 요청이 무조건 하던 tr.check 조회(요청당 DB 왕복 1회)도
-- 함께 사라졌다.
--
-- 기존 배포는 migrations/008-drop-tm-tr-tables.js 로 정리한다.
-- 테이블 구조가 필요하면 이 파일의 git 이력에 있다.
--

--
-- Final view structure for view `cur_info`
--

/*!50001 DROP VIEW IF EXISTS `cur_info`*/;
/*!50001 SET @saved_cs_client          = @@character_set_client */;
/*!50001 SET @saved_cs_results         = @@character_set_results */;
/*!50001 SET @saved_col_connection     = @@collation_connection */;
/*!50001 SET character_set_client      = utf8mb4 */;
/*!50001 SET character_set_results     = utf8mb4 */;
/*!50001 SET collation_connection      = utf8mb4_0900_ai_ci */;
/*!50001 CREATE ALGORITHM=UNDEFINED */
/*!50013 DEFINER=`root`@`localhost` SQL SECURITY DEFINER */
/*!50001 VIEW `cur_info` AS select count(0) AS `count(*)`,sum(`cin`.`cs`) AS `sum(cs)` from `cin` where (`cin`.`pi` = '/Mobius/ae-edu1/cnt-co2') */;
/*!50001 SET character_set_client      = @saved_cs_client */;
/*!50001 SET character_set_results     = @saved_cs_results */;
/*!50001 SET collation_connection      = @saved_col_connection */;

--
-- Final view structure for view `cur_info2`
--

/*!50001 DROP VIEW IF EXISTS `cur_info2`*/;
/*!50001 SET @saved_cs_client          = @@character_set_client */;
/*!50001 SET @saved_cs_results         = @@character_set_results */;
/*!50001 SET @saved_col_connection     = @@collation_connection */;
/*!50001 SET character_set_client      = utf8mb4 */;
/*!50001 SET character_set_results     = utf8mb4 */;
/*!50001 SET collation_connection      = utf8mb4_0900_ai_ci */;
/*!50001 CREATE ALGORITHM=UNDEFINED */
/*!50013 DEFINER=`root`@`localhost` SQL SECURITY DEFINER */
/*!50001 VIEW `cur_info2` AS select count(0) AS `count(*)`,sum(`cin`.`cs`) AS `sum(cs)` from `cin` where (`cin`.`pi` = '/Mobius/UTM_01/GCS_Data') */;
/*!50001 SET character_set_client      = @saved_cs_client */;
/*!50001 SET character_set_results     = @saved_cs_results */;
/*!50001 SET collation_connection      = @saved_col_connection */;

--
-- Final view structure for view `cur_info3`
--

/*!50001 DROP VIEW IF EXISTS `cur_info3`*/;
/*!50001 SET @saved_cs_client          = @@character_set_client */;
/*!50001 SET @saved_cs_results         = @@character_set_results */;
/*!50001 SET @saved_col_connection     = @@collation_connection */;
/*!50001 SET character_set_client      = utf8mb4 */;
/*!50001 SET character_set_results     = utf8mb4 */;
/*!50001 SET collation_connection      = utf8mb4_0900_ai_ci */;
/*!50001 CREATE ALGORITHM=UNDEFINED */
/*!50013 DEFINER=`root`@`localhost` SQL SECURITY DEFINER */
/*!50001 VIEW `cur_info3` AS select count(0) AS `count(*)` from `lookup` */;
/*!50001 SET character_set_client      = @saved_cs_client */;
/*!50001 SET character_set_results     = @saved_cs_results */;
/*!50001 SET collation_connection      = @saved_col_connection */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

--
-- 컨테이너 카운터 트리거 (migrations/026-cnt-counter-triggers.js 2026-12-17 · 028-cin-counter-trigger.js ·
-- 029-counter-triggers-unify.js 2026-12-21)
--
-- cnt.cni · cbs 를 cin 행이 들어오고 나가는 그 문장 안에서 바꾼다 — 어느 경로로 지워도 맞는다.
-- 넣을 때는 cin 삽입 트리거가 부모 lookup 의 st 와 cni · cbs 를 한 문장으로 올린다. 부모 lookup 행을 **먼저** 잠근다
-- (STRAIGHT_JOIN) — 컨테이너 삭제가 lookup 행 → cnt 행 순서로 잠그므로 같은 순서여야 교착이 없다. 뺄 때는 lookup
-- 삭제 트리거가 내린다(MySQL 은 FK CASCADE 로 지운 cin 행에서 트리거를 부르지 않는다). BEFORE 라 CASCADE 전에 돌고,
-- 지우는 cin 행이 있을 때만 뺀다 — cin 없이 lookup 만 들어간 행은 넣을 때 세지 않았다.
-- 앱은 이력(026 · 028/029)이 있으면 자기 증감과 st 문장을 하지 않는다(global.cnt_counter_trigger ·
-- global.cin_insert_trigger). 본문이 한 문장이라 mysql 클라이언트로 넣어도 DELIMITER 가 필요 없다. SQL_MODE 를
-- 되돌린 **뒤에** 둔다 — 트리거는 만들 때의 sql_mode 로 돌므로, 마이그레이션이 앱 커넥션으로 만든 것과 같은 모드여야
-- 한다. DEFINER 는 넣는 계정이다.
-- 글자는 migrations/029 의 statements('mysql') 와 같아야 한다(test/counter-triggers-unify).
--

CREATE TRIGGER `cin_counter_ins` AFTER INSERT ON `cin` FOR EACH ROW
  UPDATE `lookup` STRAIGHT_JOIN `cnt` ON `cnt`.`ri` = `lookup`.`ri`
     SET `lookup`.`st` = `lookup`.`st` + 1, `cnt`.`cni` = `cnt`.`cni` + 1, `cnt`.`cbs` = `cnt`.`cbs` + NEW.`cs`
   WHERE `lookup`.`ri` = NEW.`pi`;

CREATE TRIGGER `cin_counter_del` BEFORE DELETE ON `lookup` FOR EACH ROW
  UPDATE `cnt` SET `cni` = CASE WHEN `cni` > 0 THEN `cni` - 1 ELSE 0 END,
                   `cbs` = CASE WHEN `cbs` > COALESCE(OLD.`cs`, 0) THEN `cbs` - COALESCE(OLD.`cs`, 0) ELSE 0 END
   WHERE `ri` = OLD.`pi` AND OLD.`ty` = 4 AND EXISTS (SELECT 1 FROM `cin` WHERE `cin`.`ri` = OLD.`ri`);

-- Dump completed on 2020-11-05  0:01:36
