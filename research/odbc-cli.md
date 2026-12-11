# IBM Data Server Driver for ODBC and CLI (clidriver) against Db2 for z/OS and IBM i

Research notes, 2026-12-11. Driver observed: **clidriver 12.1.4** as bundled in the
`ibm_db` 3.4.0 wheel from PyPI (`ibm_db-3.4.0-cp313-cp313-manylinux_2_34_x86_64.whl`,
`clidriver/properties/version/*.swidtag` says 12.1.4; the CLI trace header says
`DB2 v12.1.4.0`, `special_87349`). The driver was only loaded through `ibm_db`; no
binary from the wheel was run directly, nothing was disassembled, and no IBM code is
copied here. All findings are black-box: bytes on the wire (TCP proxy or a scripted
fake server), the documented CLI trace (`db2cli.ini` `Trace=1`, `TraceComm=1`), the
driver's own `db2diag.log`, and IBM's public documentation.

Confidence labels: **observed** = seen on the wire in a trace file listed here;
**doc** = IBM documentation (URL given); **guess** = inference, not verified.

Traces: `research/traces/cli-*.txt`. Tools: `research/tools/cli/` (copies of the
scripts in `/tmp/cli-work/tools/`; see "Tools" at the end).

---

## 1. Findings that change db2-node

### 1.1 QTDSQL370 does mean System/370 hexadecimal floats (as the CLI driver reads it) — supports `hexFloat`

**Confidence: high (observed), with one caveat.** Trace: `cli-qtdsql370-floats.txt`.

The fake server sent the same row twice under `TYPDEFNAM QTDSQL370`, `CCSIDSBC 37`:
once with REAL/DOUBLE as S/370 HFP bytes, once as IEEE big-endian bytes.

| value sent | HFP bytes | CLI returned (HFP run) | CLI returned (IEEE run) |
| --- | --- | --- | --- |
| REAL 1.5 | `41180000` | 1.5 | 0.046875 (= `3FC00000` read as HFP) |
| DOUBLE 2.25 | `4124000000000000` | 2.25 | 0.0078125 |
| DOUBLE -118.625 | `C276A00000000000` | -118.625 | -0.3658… |
| DOUBLE 0.1 | `401999999999999A` | 0.1 | 0.0453… |

So clidriver decodes FD:OCA FLOAT4/FLOAT8 fields as HFP when the server's
TYPDEFNAM is QTDSQL370. db2-node's `hexFloat = typdefnam === 'QTDSQL370'`
(`src/session/server-profile.ts`) matches the IBM driver.

Caveat: to get past the driver's licence check (section 3) this run had the fake
server identify as **Db2 LUW on AIX** (`PRDID SQL11058`, `SRVCLSNM QDB2/AIX64`) while
sending `QTDSQL370`. It shows how the driver interprets the TYPDEFNAM, not what a
real z/OS server sends. Whether Db2 for z/OS actually sends HFP under QTDSQL370 (or
sends IEEE with a different TYPDEFNAM/TYPDEFOVR, or MDD overrides per column) is still
**unverified against a real z/OS** (guess: it does send HFP; FLOAT columns on z/OS are
stored in HFP and DRDA's 370 environment defines HFP).

Same run, also observed with QTDSQL370: big-endian SMALLINT/INTEGER/BIGINT, packed
DECIMAL, EBCDIC 37 VARCHAR/DATE/TIME/TIMESTAMP were all decoded correctly.

### 1.2 Non-ISO DATE/TIME strings are accepted — supports db2-node's lenient date parser

**Confidence: high (observed)**, same caveat as 1.1. Trace: `cli-qtdsql370-floats.txt`
(`aix-usa.out`, `aix-eur.out`).

The DATE field sent as `12/11/2026` (USA) and `11.12.2026` (EUR), TIME as
`04:30 PM` (USA) and `16.30.45` (EUR/ISO) all came back as correct
`datetime.date`/`datetime.time` values from ibm_db (USA time loses seconds, as the USA
format has none). The CLI driver therefore parses all Db2 string formats, which is
what db2-node does ("DATE and TIME are read in any Db2 format").

### 1.3 SQLCA tokens: SQLERRMSG_s uses the SBC CCSID, SQLERRMSG_m uses the MBC CCSID — supports db2-node

**Confidence: high (observed).** Trace: `cli-zos-connect-errors.txt` (`zos-904`, `zos-904m`).

An ACCRDB SQLCARD with SQLCODE -904 and EBCDIC 37 tokens:
- tokens in **SQLERRMSG_s**, ACCRDBRM `CCSIDSBC 37` → CLI message
  `SQL0904N … Reason code: "00C90081", type of resource: "00000100", and resource name:
  "DSNDB06.SYSTSTAB". SQLSTATE=57011` (correct).
- the same EBCDIC bytes in **SQLERRMSG_m** with `CCSIDMBC 1208` → tokens garbled
  (decoded as UTF-8). So the driver decodes `_m` with the MBC CCSID and `_s` with the
  SBC CCSID, and uses the CCSIDs from the ACCRDBRM that precedes the SQLCARD in the same
  reply chain. SQLSTATE and SQLERRPROC were read as EBCDIC (SBC).

db2-node already reads `_m` with `mixedCodec` and `_s` with `codec`
(`src/protocol/sql/sqlcard.ts`); this confirms that design. The emulator must put
EBCDIC tokens in `_s` (or set an EBCDIC MBC CCSID) — a mismatch garbles messages in
IBM clients.

### 1.4 Message text for z/OS SQLCODEs is formatted on the client

**Confidence: medium (observed for connect-time and LUW-identity errors; doc for the rest).**

For the -904 above, the -204 in `cli-qtdsql370-insert-params.txt`, SECCHKCD 0x0F
(→ `SQL30082N … reason "24" ("USERNAME AND/OR PASSWORD INVALID")`) and RDBNFNRM
(→ `SQL30061N`), the driver produced the `SQLnnnnN` text from its **local message
catalogue** plus the SQLCA tokens. No request went to the server for message text.
The CLI keyword list has `UseServerMsgSP`, `ServerMsgTextSP` and `ServerMsgMask`
(doc: <https://www.ibm.com/docs/SSEPGG_11.5.0/com.ibm.db2.luw.apdv.cli.doc/doc/r0007964.html>),
which by name make the driver fetch message text through a server stored procedure;
z/OS has `SYSPROC.GET_MESSAGE`
(<https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_sp_getmessage.html>).
Which procedure CLI calls with those keywords was **not observed** (guess: off by
default). For db2-node: building the message from a local table of SQLCODE texts +
tokens is the IBM-driver behaviour; "SQLCODE message text on z/OS" is not something
the server provides by default.

### 1.5 The client keeps sending its own representation (QTDSQLX86, UTF-8/UTF-16) to a QTDSQL370 server — supports db2-node

**Confidence: high (observed),** caveat as 1.1. Trace: `cli-qtdsql370-insert-params.txt`.

ACCRDB from clidriver always says `TYPDEFNAM QTDSQLX86` with `TYPDEFOVR CCSIDSBC 1208,
CCSIDDBC 1200, CCSIDMBC 1208, CCSIDXML 1208` (also to the z/OS and IBM i fakes:
`cli-zos-licence-check.txt`). For `INSERT … VALUES (?, ?, ?)` against the QTDSQL370
server the SQLDTA carried INTEGER 7 as `07000000` (little-endian), DOUBLE 7.5 as
IEEE little-endian `0000000000001E40`, and the string as nullable VARGRAPHIC
(FD:OCA type `0x39`) in UTF-16BE — even though DSCSQLSTT had described the parameter
as VARCHAR CCSID 37. SQLSTT text is UTF-8 in the mixed slot. This matches
db2-node's "the driver itself always sends QTDSQLX86 data … the server converts".
(The UTF-16 string is probably because `ibm_db` binds Python `str` as SQL_C_WCHAR —
guess.) An emulator must therefore accept QTDSQLX86/1208/1200 input regardless of
what it sends back.

### 1.6 CurrentPackageSet changes the collection in PKGNAMCSN; it is not sent as SQL — supports `packageCollection`

**Confidence: high (observed against LUW).** Trace: `cli-luw-clientinfo-packageset.txt`.

With `CurrentPackageSet=MYCOLL` every PKGNAMCSN used collection `MYCOLL` instead of
`NULLID` (`MYCOLL.SYSSTAT`, `MYCOLL.SYSSH200` …). No `SET CURRENT PACKAGESET`
statement appeared on the wire, although the doc says the keyword "issues the SET
CURRENT PACKAGESET statement after every connection"
(<https://www.ibm.com/support/knowledgecenter/SSEPGG_11.1.0/com.ibm.swg.im.dbclient.config.doc/doc/r0054617.html>);
the effect is applied client-side. A missing package fails with
`SQL0805N Package "MYCOLL.SYSSTAT 0X5359534C564C3031" was not found. SQLSTATE=51002`
— note the CLI uses the **SYSSTAT** package (static sections, here section 34) for
`CurrentSchema`, not only `SYSSHxyy`. db2-node's `packageCollection` approach
(rewrite the collection) is the same as the IBM driver's.

Related observations from the same trace (LUW server, so how a z/OS server gets them is
**not** observed):
- `CurrentSchema=SCH1` → `EXCSQLSTT` of `SYSSTAT` section 34 with one VARMIX
  parameter `SCH1` (a static `SET CURRENT SCHEMA = ?`, guess).
- Client info goes as SQL text in one `EXCSQLSET`: `SET CLIENT USERID 'CUSER'`,
  `SET CLIENT WRKSTNNAME 'WS1'`, `SET CLIENT APPLNAME 'APP1'`,
  `SET CLIENT ACCTNG 'SQL12014Linux/X8664       APP1                CUSER   ',X'05','ACCT1'`.
  Without keywords the driver still sends `SET CLIENT WRKSTNNAME '<hostname>'`.
  This is LUW syntax; db2-node's note that z/OS needs `WLM_SET_CLIENT_INFO` or another
  mechanism stands. What clidriver does on z/OS could not be observed (licence check).
- `SET CURRENT LOCALE LC_CTYPE = 'en_US'` is sent in an EXCSQLSET right after connect
  (to LUW; also to the LUW-identity fake).

### 1.7 Security mechanism: clidriver tries EUSRIDPWD (SECMEC 9) first

**Confidence: high (observed).** Traces: all `cli-*` connect sequences.

Without an `Authentication` keyword, the first ACCSEC asks for SECMEC 9 with a 32-byte
SECTKN (256-bit DH public value). Db2 LUW 11.5.8 answered `ACCSECRD SECMEC 3,5
SECCHKCD 01` and the driver retried with SECMEC 3 (USRIDPWD, clear text) in a new
ACCSEC chained with SECCHK and ACCRDB. The fakes did the same. An emulator that only
supports SECMEC 3 works with this fallback; db2-node's `firstSecMec`/`fallbackSecMec`
logic is the same shape. (Note: plain USRIDPWD over non-TLS is what IBM's driver does
here too.)

### 1.8 Nothing contradicts db2-node's z/OS assumptions; three remain unverified

- PRDID→product mapping (`DSN`/`QSQ`/`SQL`): consistent with how the driver treats the
  fakes (the licence check is enforced for `DSN…`/`QSQ…`, see 3).
- Integers big-endian under QTDSQL370: observed decode, consistent.
- **Unverified**: what a real z/OS puts in EXCSATRD/ACCRDBRM (manager levels, TYPDEFOVR
  CCSIDs, whether it accepts UNICODEMGR/CCSIDMGR 1208), SQLDARD layout at z/OS's SQLAM
  level, and whether z/OS uses MDD/SDA overrides in QRYDSC. The CLI driver could not be
  driven past the licence check with a z/OS identity, so none of this could be learnt
  from it.

---

## 2. Emulator requirements (from this research)

1. **Licence check call** (observed): immediately after ACCRDBRM (no other SQL before
   it), clidriver sends `EXCSQLSTT` on package **`DB2LIC.SYSLIC`**, section 1,
   `OUTEXP TRUE`, with an SQLDTA of 7 nullable VARMIX parameters (host name, client IP,
   user id, client version `1201`, two nulls, and a 600-byte INOUT buffer), chained
   with `RDBCMM`. On -805 it retries once with a second consistency token and a 6-param
   variant. The emulator must answer this call (it must not hang or send a protocol
   error). The realistic answer is what an **unactivated** z/OS gives:
   `SQLCARD SQLCODE -805 SQLSTATE 51002` tokens
   `<loc>.DB2LIC.SYSLIC.<token-hex>`, `DB2LIC`. Then the IBM driver ends with
   `SQL1598N … licensing problem. SQLSTATE=42968`. This is the documented situation for
   a z/OS without `db2connectactivate`. See 3 for why the emulator should not do more.
2. **IBM clients and the emulator**: IBM's CLI (and per the docs JCC, guess) will only
   work against an emulator that identifies as z/OS/IBM i if the client has a
   **client-side DB2 Connect licence file** (`db2consv_*.lic` in `clidriver/license`).
   Whether that skips the `DB2LIC.SYSLIC` call was not testable (no licence file
   available). Plan the emulator's test suite around db2-node and other non-IBM
   clients; treat IBM-driver compatibility as "works for licensed users, unverified".
3. **EXCSATRD / ACCRDBRM shape** accepted by clidriver (observed, z/OS identity):
   EXCSATRD with `EXTNAM`, `MGRLVLLS AGENT 10, SQLAM 10, CMNTCPIP 5, RDB 8, SECMGR 10,
   UNICODEMGR 0`, `SRVCLSNM 'DB2'`, `SRVNAM`, `SRVRLSLV 'DSN12015'`, all DDM strings in
   EBCDIC; ACCRDBRM with `SVRCOD 0, PRDID 'DSN12015', TYPDEFNAM 'QTDSQL370',
   TYPDEFOVR(CCSIDSBC 37, CCSIDMBC 1208)` + null SQLCARD. Those were accepted without
   error (the values themselves are guesses at what real z/OS sends, not verified).
   IBM i identity: `SRVCLSNM 'QAS'`, `PRDID 'QSQ07050'`, `QTDSQL400`, also accepted.
4. **Requests to accept from clidriver**: ACCSEC SECMEC 9 + SECTKN (answer with the
   supported list + SECCHKCD 01, or implement EUSRIDPWD), then ACCSEC/SECCHK/ACCRDB in
   one chain; `RDBCMM` with `RLSCONV`; later EXCSAT carrying only `CCSIDMGR 1208`
   (sent to LUW identities after connect). Commands seen post-connect (LUW identity):
   EXCSQLSET (several SQLSTT objects in one command), PRPSQLSTT with SQLATTR
   `WITH HOLD`, OPNQRY with `QRYBLKSZ 0xFFFF, MAXBLKEXT -1, QRYCLSIMP 1, DYNDTAFMT,
   SMLDTASZ`, DSCSQLSTT (`TYPSQLDA 1`), EXCSQLSTT with SQLDTA, EXCSQLIMM, RDBCMM.
5. **Errors at connect**: SECCHKRM `SECCHKCD 0F` → SQL30082N reason 24; RDBNFNRM →
   SQL30061N; an ACCRDB SQLCARD with a negative SQLCODE → that SQLCODE's message.
   When SECCHK fails, do not answer the chained ACCRDB (the fake sends nothing for it
   and the driver reports SQL30082N).
6. **SQLDARD at SQLAM 10** must match LUW's layout byte for byte (an SQLDARD built from
   the DRDA 4 layout crashed the driver with a segfault + `ADM2503C datastream parsing
   error` in `db2diag.log`): full SQLCA, `FF` SQLDHGRP, then per column
   precision, scale, 8-byte length, type, CCSID, 8 zero bytes, `00` SQLDOPTGRP,
   unnamed, name_m, name_s, then 10 zero bytes and `FF FF FF`. (This is the LUW 11.5
   capture shape; z/OS's real layout is unverified.)
7. **SQLCA tokens**: EBCDIC tokens go in SQLERRMSG_s (see 1.3).
8. **Floats**: under QTDSQL370 send REAL/DOUBLE as HFP (see 1.1); under QTDSQL400 send
   IEEE (DRDA definition; not separately tested with CLI).

---

## 3. The DB2 Connect licence check in detail

### What the docs say
- Connecting directly from a client driver to Db2 for z/OS or Db2 for IBM i needs a
  DB2 Connect licence: either a client-side licence file (`db2consv_ee.lic` etc. copied
  into the driver's `license` folder; for JCC a `db2jcc_license_*.jar` on the
  classpath) or **server-side activation** with `db2connectactivate`
  (<https://community.ibm.com/community/user/datamanagement/blogs/shilu-mathai2/2023/05/05/everything-about-db2-connect-licensing>).
- `db2connectactivate` "creates a stored procedure named `SYSIBM.DB2CON_LIC` … the
  license key is stored with it", then "creates a static package, `DB2LIC.SYSLIC`,
  which calls that procedure, and grants execute on the package to all users"
  (<https://www.ibm.com/support/knowledgecenter/SSEPGG_11.1.0/com.ibm.db2.luw.licensing.doc/doc/r0057377.html>).
  Its `-bind` option also binds the CLI/JCC dynamic packages, by default into `NULLID`.

### What the driver does (observed)
Traces: `cli-zos-licence-check.txt`, `cli-zos-licence-805.txt`,
`cli-ibmi-licence-check.txt`, `cli-luw-baseline.txt` (second file).

1. EXCSAT/ACCSEC → ACCSEC/SECCHK/ACCRDB as for LUW.
2. Straight after ACCRDBRM: `EXCSQLSTT PKGNAMCSN(<RDBNAM>, DB2LIC, SYSLIC, token
   4F42614456454677 "OBaDVEFw", section 1)`, `RDBCMTOK 1`, `OUTEXP 1`,
   `QRYBLKSZ 0xFFFF`, `MAXBLKEXT -1`, `MAXRSLCNT -1`, `MONITOR`; SQLDTA with
   FDODSC `3F 0009, 3F 0009, 3F 0008, 3F 0004, 3F 0001, 3F 0001, 3F 0258` and data
   `'localhost'`, `'127.0.0.1'`, `'DB2INST1'`, `'1201'`, NULL, NULL, 600 zero bytes;
   chained `RDBCMM`.
3. If the answer is -805, a second `EXCSQLSTT` on the same package name with token
   `6F41366357454677` ("oA6cWEFw") and 6 parameters (no 600-byte buffer).
4. Neither answer (-805, or a bare success with no output parameters) satisfies the
   driver for a `DSN…` or `QSQ…` server: `SQL1598N … SQLSTATE=42968`, and
   `db2diag.log` records `sqleuPerformServerActivationCheck probe:110` with
   `ADM12008C The product "IBM Data Server Driver For ODBC and CLI" does not have a
   valid license key installed and the evaluation period has expired.`
5. Same call, same package, for the **IBM i** identity.
6. The driver makes the same kind of call (token `5042354A4C464A77`, 7 params) to
   **Db2 LUW** too, at least once its licence cache file `clidriver/cfgcache/conlic.bin`
   is populated (the very first LUW connect did not). LUW answers -805 and the
   connection carries on: for LUW servers the result is not enforced.
7. The driver writes state to `clidriver/cfgcache/conlic.bin` (shipped empty; 6.6 KB
   after these experiments). It was reset to empty after the experiments; a copy of the
   polluted file is in `/tmp/cli-work/logs/conlic.bin.after-experiments` (not
   inspected).

### Consequences
- With a z/OS or IBM i identity, an emulator **cannot** be used with IBM's CLI driver
  unless the client has a DB2 Connect licence (client-side file), or the emulator
  reproduces what `DB2CON_LIC` returns for an activated server. The latter would mean
  emulating IBM's licence-key verification, i.e. working around IBM's licensing; this
  research did not try it and the emulator should not do it. The 600-byte INOUT buffer
  presumably carries the activation data (guess; not examined).
- Recommended emulator behaviour: answer `DB2LIC.SYSLIC` with -805 (unactivated
  server). IBM drivers then fail with the documented SQL1598N, which is honest and
  explains itself to users.
- The QTDSQL370 decoding experiments in 1.1/1.2/1.5 used an LUW identity (LUW servers
  need no DB2 Connect licence), only to learn how the driver decodes a data
  representation. Do **not** ship an emulator mode that presents a z/OS-like server
  as LUW to IBM drivers to avoid the licence check.

---

## 4. Documented CLI/ODBC keywords relevant to z/OS / IBM i

From the keyword list by category
(<https://www.ibm.com/docs/SSEPGG_11.5.0/com.ibm.db2.luw.apdv.cli.doc/doc/r0007964.html>)
plus individual pages where fetched. Descriptions of the individual keywords were not
all fetched; items marked **guess** are from general knowledge of the keyword, not
verified in this session.

| Keyword | Category | Relevance / behaviour |
| --- | --- | --- |
| `CurrentPackageSet` | Enterprise | Collection for all CLI packages. Observed: rewrites PKGNAMCSN collection (1.6). Reserved: NULLID, NULLIDR1, NULLIDRA (doc r0054617). |
| `CurrentPackagePath` | Enterprise | z/OS `CURRENT PACKAGE PATH` (guess: sent as SET statement). |
| `CurrentSQLID` | Enterprise | z/OS-only `SET CURRENT SQLID` after connect (guess, flow not observed). |
| `CurrentSchema` | Enterprise | Observed (LUW): static `SYSSTAT` section 34 with a parameter. |
| `DBName`, `SysSchema`, `SchemaList`, `TableType`, `ReturnSynonymSchema`, `GranteeList`, `GrantorList`, `ReportPublicPrivileges` | Enterprise | Catalog-function filtering; the sample `db2cli.ini` shipped in clidriver shows `SchemaList="'OWNER1','OWNER2',CURRENT SQLID"` "Assuming dbalias2 is a database in DB2 for MVS". `SysSchema` redirects catalog queries to another schema of catalog views (guess: z/OS SYSIBM views). |
| `CLIPkg`, `OnlyUseBigPackages` | Enterprise | Number/size of `SYSSHxyy`/`SYSLHxyy` packages (doc names; guess on effect). |
| `ServerMsgMask`, `ServerMsgTextSP`, `UseServerMsgSP` | Enterprise | Server-side message text retrieval (1.4); not default. |
| `SQLCODEMAP` | Enterprise | Maps host SQLCODEs to LUW ones (guess, by name). |
| `Patch1`, `Patch2` | Service | Workarounds; several Patch2 values exist for host servers (not fetched). |
| `DateTimeStringFormat`, `MapDateDescribe`, `MapTimeDescribe`, `MapTimestampDescribe`, `Graphic`, `BitData`, `MapGraphicDescribe` | Data type | Client-side presentation; do not change the wire (guess). Non-ISO server formats are parsed anyway (1.2). |
| `LOBMaxColumnSize`, `ClientBuffersUnboundLOBS`, `AllowGetDataLOBReaccess`, `BlockLobs`, `MaxLOBBlockSize`, `StreamGetData` | Optimization | LOB fetch strategy (locators vs inline). Not observed. |
| `BlockForNRows`, `QueryPrefetch`, `MaxBlkExt`, `FET_BUF_SIZE`, `OptimizeForNRows` | Optimization | Query block flow; default OPNQRY seen: `QRYBLKSZ 0xFFFF`, `MAXBLKEXT -1`. |
| `ReceiveTimeout`, `ConnectTimeout`, `QueryTimeoutInterval`, `Interrupt` | Environment | Client-side; `Interrupt` chooses INTRDBRQS vs socket close (guess). |
| `Authentication`, `Security`, `SSL*` | File DSN | Default observed: try SECMEC 9 then fall back (1.7). |
| `AutoCommit`, `TxnIsolation`, `CursorHold`, `Mode` | Transaction | Isolation maps to package-name letters (`SYSSH2xx` = CS etc.); with autocommit the driver chains `RDBCMM` (observed). |
| `ClientAcctStr`, `ClientApplName`, `ClientUserID`, `ClientWrkStnName`, `ClientCorrelationToken` | Transaction | Max 255 each; z/OS supports all, IBM i all but `ClientCorrelationToken`; set before a transaction starts; z/OS registers `CURRENT CLIENT_ACCTNG/APPLNAME/CORR_TOKEN/USERID/WRKSTNNAME` (doc r0061010). Wire form to LUW observed (1.6); to z/OS not observed. |

`db2cli bind @ddcsmvs.lst` / `@ddcs400.lst`: the instance-less clidriver ships only
`bnd/db2cli.lst`, `db2cli.bnd`, `db2clipk.bnd`, `db2clist.bnd`, `db2ajgrt.bnd`,
`db2spcdb.bnd` — **no `ddcsmvs.lst`/`ddcs400.lst`** in this package. Package names
seen on the wire: `SYSSH200` (dynamic, CS, small), `SYSSTAT` (static helper
statements), `SYSLIC` (licence). (`db2clist.bnd` is presumably SYSSTAT — guess.)

---

## 5. LUW baseline facts (observed, `cli-luw-baseline.txt`)

- EXCSAT: `EXTNAM` (EBCDIC, process name + pid + host user + db + `DB2` + build), 
  `MGRLVLLS AGENT 10, SQLAM 11, CMNTCPIP 5, RDB 12, SECMGR 11, UNICODEMGR 1208`,
  `SRVCLSNM 'QDB2/LINUXX8664'`, `SRVRLSLV 'SQL12014'`. LUW 11.5.8 answers
  `AGENT 10, SQLAM 10, CMNTCPIP 5, RDB 8, SECMGR 10, UNICODEMGR 0`.
- ACCRDB: `RDBACCCL SQLAM`, `CRRTKN` (`<ip>.<port>.<yymmddhhmmss>` in EBCDIC),
  `PRDID SQL12014`, `TYPDEFNAM QTDSQLX86`, TYPDEFOVR 1208/1200/1208/XML 1208,
  `PRDDTA`, `TRGDFTRT TRUE`.
- After ACCRDB: `EXCSAT` with only `CCSIDMGR 1208` (switches DDM strings to UTF-8),
  `EXCSQLSET` (`SET CLIENT WRKSTNNAME`, `SET CURRENT LOCALE LC_CTYPE`), then the
  statement: `PRPSQLSTT` (+ `SQLATTR 'WITH HOLD '`) + `OPNQRY` in one chain, package
  `NULLID.SYSSH200` token `SYSLVL01`, section 4 for cursors, 65 for EXCSQLIMM.

---

## 6. Tools

`research/tools/cli/` (same as `/tmp/cli-work/tools/`):
- `proxy.py PORT HOST PORT LOG` — TCP proxy logging hex and decoded DSS/DDM.
- `fakehost.py PORT LOG key=value…` — scripted fake z/OS/IBM i server
  (`profile=zos|ibmi`, `float=hex|ieee`, `prdid=`, `srvclsnm=`, `typdef=`, `sbc/mbc/dbc=`,
  `syslic=805|551|ok|drop`, `secchkcd=0F`, `accrdb=rdbnfnrm`, `accrdb_sqlcode=…`,
  `tokslot=s|m`, `datefmt=usa|eur`).
- `ddm.py` (decoder; code-point names extracted from db2-node into `cp.json`),
  `redecode.py`, `client_luw.py`, `client_q.py`, `run_variant.sh`, `run_q.sh`,
  `db2cli.ini.trace-example` (CLI trace settings; use with `DB2CLIINIPATH`).
- Setup: `python3 -m venv venv && venv/bin/pip install ibm_db` (3.4.0 wheel bundles
  clidriver 12.1.4), run clients with `DB2CLIINIPATH=<dir with db2cli.ini>`.
