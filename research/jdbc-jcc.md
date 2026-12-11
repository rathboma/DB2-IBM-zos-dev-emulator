# IBM JCC (JDBC) against Db2 for z/OS and IBM i: what differs from Db2 LUW

Research notes, December 2026. Sources:

- **IBM documentation**, cited by URL.
- **Black-box runs** of the driver from Maven Central (`com.ibm.db2:jcc`) against:
  - Db2 LUW 11.5.8 (the `db2luw` container), and
  - our own scripted fake DRDA server, which answers the handshake as Db2 for z/OS (`DSN12015`, `QTDSQL370`, CCSID 37) or as Db2 for i (`QAS`, `QSQ07050`, `QTDSQL400`).

JCC was not decompiled or disassembled. Everything below is either from IBM docs or seen on the wire or in JCC's documented trace (`traceLevel=-1`). Stack-frame method names quoted once in §3 come from JCC's own exception trace output.

Drivers used:

| Maven version | Driver version | Notes |
| --- | --- | --- |
| 12.1.5.0 | 4.38.7 | Current. Cannot get past the licence check against a fake z/OS (§3). |
| 11.5.8.0 | 4.32.28 | Used for everything after connect. Run with `db2jcc_license_cisuz.jar` copied from the Db2 11.5 image (§3). |

So the post-connect z/OS observations come from 4.32.28. The LUW runs show 4.32 and 4.38 behaving the same where both were checked (package names, client-info flows).

Traces are in `research/traces/jcc-*.txt`. Each file holds our fake server's decoded request tree and hex, then JCC's own trace. Tools are in `research/tools/jcc/`:

- `fakehost.py`: the fake server. It has options for profile, SQLAM, UNICODEMGR, CCSIDs, TYPDEFNAM, float format and SQLERRMC slot.
- `ProbeZ.java`, `Probe.java`: the test programs.
- `run.sh`: runs one probe against the fake server.
- `proxy.py`: a recording TCP proxy.

Confidence labels:

- **High**: observed directly.
- **Medium**: observed against our fake only, and depends on what a real z/OS sends.
- **Guess**: inferred.

---

## 1. Findings that change db2-node

1. **QTDSQL370 does mean System/370 hex floats, and TYPDEFNAM alone decides it.** (High for JCC's interpretation.)
   - Under `QTDSQL370`, JCC decoded HFP bytes `41 18 00 00 …` as 1.5 and `C1 24 …` as -2.25. IEEE bytes under the same TYPDEFNAM came out as 0.046875 and -0.0078125, which is HFP decoding.
   - With `QTDSQL400` and the same HFP bytes, JCC read IEEE (9.5, -655360.0). That held even when the server class was z/OS (`DB2`).
   - With `QTDSQL370` and an IBM i server class (`QAS`), JCC decoded HFP.
   - So db2-node's `hexFloat = typdefnam === 'QTDSQL370'` matches JCC exactly. It must stay tied to TYPDEFNAM, not to PRDID or the server class.
   - This settles how *clients* interpret QTDSQL370. It does not prove that a real z/OS server declares QTDSQL370. Whether it does is a separate question; DRDA and every published z/OS description say it does (Medium).
   - Evidence: `traces/jcc-zos-query-hexfloat.txt`, `jcc-zos-query-ieeefloat.txt`, `jcc-zos-typdef400-hexfloat.txt`, `jcc-ibmi-typdef370-hexfloat.txt`.

2. **JCC uses different package names on z/OS: large packages `SYSLHxyy`, not `SYSSHxyy`.** (High for JCC 4.32. Whether real z/OS has `SYSSH*` bound depends on the site.)
   - Against the fake z/OS, every dynamic statement used `NULLID.SYSLH200` (and `SYSLH100` for UR, `SYSLH400` for RR) with token `SYSLVL01`.
   - Prepared statements used section 1 and up. EXCSQLIMM and EXCSQLSET used **section 385 (X'0181')**, the last section of a 385-section large package.
   - Against LUW (4.32 and 4.38) and against the fake IBM i, JCC used `NULLID.SYSSH200` with section 65 (X'0041') for immediate statements.
   - Naming: S/L = small (64 statements) or large (384 statements); H/N = WITH HOLD or not; x = isolation 1–4; yy = package number ([IBM technote on CLI packages](https://www.ibm.com/support/pages/75-ways-demystify-db2-9-tech-tip-db2-cli-packages-demystified)).
   - db2-node hard-codes `SYSSH200/201/202`, 65 sections, for every server. A z/OS site that bound only JCC's packages with `DB2Binder` might not have `SYSSH*`. A site that ran `db2 bind @ddcsmvs.lst` has both (Guess).
   - **Recommendation:** on z/OS, default to `SYSLHxyy` with 385 sections, or try `SYSSH` and fall back to `SYSLH` on -805. Also make the package id, as well as the collection, configurable.
   - Evidence: `jcc-zos-full.txt`, `jcc-ibmi-full.txt`, `jcc-zos-props.txt`.

3. **JCC sends client info to z/OS as `SET CLIENT …` strings in EXCSQLSET, not through `WLM_SET_CLIENT_INFO`.** (High for JCC 4.32.)
   - After `setClientInfo`, JCC put an EXCSQLSET (package `SYSLH200`, section 385) in front of the next statement, holding several SQLSTTs:
     - `SET CLIENT USERID 'enduser1'`
     - `SET CLIENT WRKSTNNAME 'wks1'`
     - `SET CLIENT APPLNAME 'probeapp'`
     - `SET CLIENT ACCTNG 'JCC04320wks1              probeapp            enduser1',X'06','acct42'`
   - The accounting string has a z/OS shape: product id, workstation padded to 18, application name padded to 20, user, then a hex length and the accounting information.
   - The connection properties `currentSQLID`, `currentSchema` and `clientApplicationInformation` became `SET CURRENT SQLID = 'PRODID'`, `SET CURRENT SCHEMA = 'APPSCH'`, `SET CLIENT APPLNAME …` and `SET CLIENT ACCTNG …`. These go in one EXCSQLSET chained before the first statement.
   - db2-node's README says `SET CLIENT` is LUW syntax and z/OS needs `SYSPROC.WLM_SET_CLIENT_INFO`. That is contradicted, at least for what IBM's own driver sends over DRDA. These strings are DRDA special-register settings that DDF accepts, not ordinary SQL.
   - db2-node can use EXCSQLSET with `SET CLIENT …` on z/OS. The emulator must accept them.
   - Difference: on LUW and IBM i, JCC sends `SET CLIENT WRKSTNNAME '<client ip>'` with the first statement of every connection. On z/OS it does not, because the workstation already travels in the ACCRDB `PRDDTA`.
   - Evidence: `jcc-zos-full.txt`, `jcc-zos-props.txt`, `jcc-ibmi-full.txt`.

4. **`currentPackageSet` changes only the collection in PKGNAMCSN.** (High.)
   - `currentPackageSet=MYCOLL` produced `MYCOLL.SYSLH200` and `MYCOLL.SYSSTAT`, with no `SET CURRENT PACKAGESET` statement. That matches db2-node's `packageCollection`.
   - The licence-check package stays `DB2LIC.SYSLIC`.

5. **JCC's request-side data representation is the same for every server.** (High.)
   - ACCRDB always declares `TYPDEFNAM QTDSQLASC` with TYPDEFOVR CCSIDSBC 1208, CCSIDDBC 1200, CCSIDMBC 1208 and CCSIDXML 1208. So it sends big-endian integers, IEEE floats and UTF-8 strings, to z/OS and LUW alike.
   - SQL text goes in the mixed (`_m`) half of SQLSTT, in UTF-8, even when the server's MBC is 65535.
   - db2-node sends `QTDSQLX86` (little-endian) everywhere. That is legal DRDA, but no IBM client does it to z/OS, so it is the least-tested path on a real DDF.
   - **Recommendation (Medium):** consider declaring `QTDSQLASC` like JCC, or at least test X86 input on a real z/OS early.

6. **JCC encodes parameters differently on z/OS.** (High.)
   - **TIMESTAMP:** a `java.sql.Timestamp` goes as **TIMESTAMP WITH TIME ZONE**: DRDA type X'B7' (nullable), length 38, `2024-02-29-13.14.15.123456000000+00:00`, with the JVM zone offset appended. To LUW it goes as type X'25', length 32, 12-digit fraction. To IBM i it goes as X'25', length 26.
   - **BigDecimal:** sent as DECFLOAT(34) (X'BB', 16 bytes) to all three.
   - **DATE and TIME:** ISO strings in UTF-8 (`13:14:15`).
   - db2-node does not need to copy the TSTZ choice. The emulator must accept X'B6'/X'B7' in SQLDTA.
   - Evidence: `jcc-zos-full.txt`, `jcc-ibmi-full.txt`, `jcc-luw-baseline-4.38.txt`.

7. **SQLERRMC slots: JCC decodes `SQLERRMSG_m` with CCSIDMBC and `SQLERRMSG_s` with CCSIDSBC.** (High.)
   - With MBC 65535 and tokens in `_m`, JCC reports `SQLERRMC=null`. With tokens in `_s` it decodes them with CCSID 37. EBCDIC tokens in `_m` with MBC 1208 came out garbled.
   - So an SBCS-only z/OS subsystem has to use the `_s` slot. db2-node's SQLCA reader already handles both slots.
   - Evidence: `jcc-zos-errmc-*.txt`.

8. **Non-ISO DATE and TIME from a QTDSQL370 server are parsed by JCC too.** (High.)
   - USA (`02/29/2024`, `01:14 PM`) and EUR (`29.02.2024`, `13.14.15`) came back as ISO values. This supports db2-node's lenient parser.
   - Evidence: `jcc-zos-usa-date.txt`.

9. **Server identity.** (High.)
   - JCC's `getDatabaseProductName()` is SRVCLSNM with a leading `Q` removed: `QDB2/LINUXX8664` gives `DB2/LINUXX8664`, `QAS` gives `AS`. Our `DB2` gave `DB2`.
   - The product version is the PRDID. `DSN12015` was reported as major.minor `12.1`.
   - The emulator must send SRVCLSNM `DB2` for z/OS (Medium; this is the generally reported value) and `QAS` for IBM i.

10. **UNICODEMGR.**
    - JCC asks for UNICODEMGR 1208 in EXCSAT. If the server grants it, every later DDM character parameter is UTF-8 in both directions; only the ACCSEC chained with EXCSAT stays EBCDIC.
    - Our fake answered EBCDIC after granting it, and JCC failed with "unsupported value: 0x2f" (TYPDEFNAM).
    - LUW 11.5 answers UNICODEMGR 0 (not supported).
    - Whether z/OS grants it is unknown. The emulator should not grant it, or must switch its own DDM strings to UTF-8 if it does. db2-node already tracks `ddmCcsid`.
    - Evidence: `jcc-zos-unicodemgr.txt`.

## 2. Emulator requirements

### 2.1 Licence check: IBM's JDBC driver will refuse the emulator unless the user has a licence

See §3 for detail.

- With no licence file, JCC 4.32 and 4.38 call the stored procedure `SYSIBM.DB2CON_LIC` right after ACCRDBRM, through the static package `DB2LIC.SYSLIC`. Both names are documented as created by `db2connectactivate` ([IBM docs](https://www.ibm.com/support/knowledgecenter/SSEPGG_11.1.0/com.ibm.db2.luw.licensing.doc/doc/r0057377.html)).
- JCC then checks an OUT parameter. Without a valid answer it fails with SQLCODE -4230, SQLSTATE 42968.
- The answer is IBM's activation key material. We did not try to produce or guess it, and the emulator must not try. That would be circumventing IBM's licence enforcement.
- What the emulator can do:
  - Answer the CALL cleanly with SQLCODE -440 or -805 (procedure or package not found). JCC then reports -4230, the same message a real z/OS without Db2 Connect activation gives.
  - Document that JCC users need a Db2 Connect licence. That means a `db2jcc_license_consv*.jar` for 4.33+, or `db2jcc_license_cisuz.jar` for older drivers; see §3.
  - Note that db2-node, and other non-IBM DRDA clients, do no licence check.

### 2.2 What to send so clients behave as against z/OS

| Item | Value | Confidence |
| --- | --- | --- |
| EXCSATRD SRVCLSNM | `DB2` | Medium |
| SRVRLSLV / PRDID | `DSNvvrrm`, e.g. `DSN12015` or `DSN13015`; JCC derives the version from it | High |
| EXTNAM, SRVNAM | Free text | High |
| MGRLVLLS | AGENT 10, SQLAM 10, RDB 8, SECMGR 9 or 10, CMNTCPIP 8. JCC accepted SQLAM 7 and 10. Omit UNICODEMGR, or answer 0. | Medium |
| ACCSEC | List the supported SECMECs. JCC 4.38 first asks SECMEC 9 with ENCALG 2 (AES) and a 64-byte SECTKN. If the answer is SECMEC 3 plus SECCHKCD X'01', it retries ACCSEC with SECMEC 3 (still carrying the SECTKN) and sends SECCHK with a plain PASSWORD. JCC 4.32 asks SECMEC 3 directly. | High |
| ACCRDBRM | SVRCOD 0, PRDID, TYPDEFNAM `QTDSQL370`, TYPDEFOVR (CCSIDSBC 37, CCSIDDBC/CCSIDMBC 65535 or real ones), and CRRTKN when the client sent none. No connect SQLCARD is needed: JCC accepts ACCRDBRM alone. LUW sends one with tokens. | High |
| DDM strings | EBCDIC (CP500/37) while UNICODEMGR is not granted | High |
| Row data | Big-endian integers, HFP REAL/DOUBLE, packed decimal, EBCDIC text under the SBC CCSID. DATE/TIME may be in the site's format. | High for JCC's reading |
| SQLCA | Big-endian SQLCODE/SQLERRD. SQLSTATE and SQLERRPROC in EBCDIC. Tokens in `_s` when MBC is 65535. | High |

### 2.3 What JCC does that the emulator must accept

- **Packages:**
  - `NULLID.SYSLHxyy` (x = 1, 2, 3, 4), token `SYSLVL01`. Prepared statements used section 1 (the only one seen; presumably 1..384 are used in turn). Section 385 is used for EXCSQLIMM and EXCSQLSET.
  - `NULLID.SYSSTAT` (section 2 seen) for catalog and other `CALL`s.
  - `DB2LIC.SYSLIC` for the licence call.
  - `<collection>` from `currentPackageSet` or `jdbcCollection`.
  - The emulator should accept any package name, or at least these. Real z/OS returns -805 for packages that are not bound; make that a switch.
- **EXCSQLSET** with several SQLSTTs (`SET CLIENT USERID|WRKSTNNAME|APPLNAME|ACCTNG`, `SET CURRENT SQLID`, `SET CURRENT SCHEMA`). Reply with one SQLCARD.
- **MONITOR (X'1900')** on most commands, with flags X'E0000000' or X'A0000000'. The emulator may ignore it: JCC worked without MONITORRD.
- **Deferred prepare chains:**
  - `PRPSQLSTT(RTNSQLDA=F1, TYPSQLDA=4) + SQLATTR + SQLSTT + OPNQRY`. OPNQRY carries QRYBLKSZ 32767, QRYCLSIMP 1, OUTOVROPT 3, DYNDTAFMT F1, MEDDTASZ, SMLDTASZ and QRYEXTDTASZ.
  - `PRPSQLSTT + SQLATTR('WITH EXTENDED INDICATORS') + SQLSTT + DSCSQLSTT(TYPSQLDA=1) + EXCSQLSTT + SQLDTA`. The SQLDTA is built from the Java types before any describe.
- **Error replies:** if PRPSQLSTT fails, the chained OPNQRY must get `OPNQFLRM` (X'2212') plus SQLCARD. Our first fake sent OPNQRYRM with SVRCOD 8, and JCC broke the connection with "DRDA Data Stream Syntax Error, reason 0xE".
- **SQLDTA types:** X'B7' TIMESTAMP WITH TIME ZONE (length 38), X'BB' DECFLOAT(34), X'3F' VARMIXED 32767 in UTF-8, X'21' DATE (10), X'23' TIME (8).
- **Catalog:** `getTables` → `CALL SYSIBM.SQLTABLES` (EXCSQLSTT with PRCNAM, package `SYSSTAT`, 5 VARMIXED parameters). JCC expects a result set back. The emulator needs the `SYSIBM.SQL*` catalog procedures, or JCC metadata calls fail with -4476.
- **`getMessage` with `retrieveMessagesFromServerOnGetMessage=true`** → `CALL SYSIBM.SQLCAMESSAGE` with the SQLCA fields as parameters, plus OUT parameters for the message.
- **Commit and rollback:** RDBCMM / RDBRLLBCK → ENDUOWRM (UOWDSP 1) plus null SQLCARD.

## 3. Licence check in detail

What JCC's trace reports when it starts:

| Classpath | Target server licensing restrictions | License editions |
| --- | --- | --- |
| Maven jar alone | `{ z/OS: disabled; SQLDS: disabled; iSeries: disabled; DB2 for Unix/Windows: disabled; Cloudscape: enabled; Informix: enabled }` | — |
| With `db2jcc_license_cisuz.jar` | `enabled` for all | 4.38: `LU, ZS, IS, AS, EE, PE, AAS, AZS, AIS, Db2, TL` all "not found". 4.32 lists fewer. |

What happens on connect:

1. **4.38.7, no licence jar, fake z/OS.** After ACCRDBRM the first request is an EXCSQLSTT with:
   - PKGNAMCSN: RDB = the URL database, collection `DB2LIC`, package `SYSLIC`, an 8-byte token, section 1;
   - RDBCMTOK, OUTEXP, QRYBLKSZ, MAXBLKEXT, MAXRSLCNT, RSLSETFLG;
   - PRCNAM `SYSIBM.DB2CON_LIC`;
   - an SQLDTA of 7 nullable VARMIXED parameters: client IP, client host, user id, driver level `043800`, then null, null, null. Parameter 7 is registered as an OUT VARCHAR.

   Then RDBCMM. With no OUT value, JCC raises -4472 internally, then -4230 SQLSTATE 42968. The message is "license was invalid or was not activated for the DB2 for z/OS subsystem … appropriate consv license edition jar". The exception trace names `checkForLicenseRestrictions` → `isLicenseValidatedWithServerLicenseProc` → `callLicenseProcStaticV9`.

   Trace: `jcc-zos-licence-check-4.38.txt`.

2. **4.32.28, no jar.** The same CALL, then a second CALL with a different token and 6 parameters (an older procedure signature), then -4230. Trace: `jcc-zos-licence-check-4.32-nolic.txt`.

3. **4.38 + `db2jcc_license_cisuz.jar`.** Still -4230. The 12.1-level driver needs a 12.1 `consv` edition jar, which matches IBM's statement that "a 12.1 driver needs a 12.1 license" ([IBM community blog](https://community.ibm.com/community/user/datamanagement/blogs/shilu-mathai2/2023/05/05/everything-about-db2-connect-licensing)). Trace: `jcc-zos-licence-check-4.38-cisuz.txt`.

4. **4.32 + cisuz.** It tries the server procedure (twice), and when that yields nothing it accepts the client licence and connects. `useClientSideLicenseFirst=1` did not stop the procedure calls in 4.32. Trace: `jcc-zos-licence-4.32-cisuz.txt`.

5. **IBM i (`QAS`).** The same `DB2LIC.SYSLIC` call, without PRCNAM: the CALL is static in the package. The error is also -4230, with the same text naming z/OS. Trace: `jcc-ibmi-licence-check-4.38.txt`.

Server-side activation, from the docs:

- `db2connectactivate` creates `SYSIBM.DB2CON_LIC` "along with the key" and the package `DB2LIC.SYSLIC`, and grants EXECUTE to PUBLIC.
- `-checkexisting` reports the installed licence.

What the procedure returns is not documented, and we did not try to work it out.

Policy note: the cisuz jar used here was copied from the Db2 11.5 Community Docker image, only to observe driver behaviour against our own fake server. Using it against real systems is governed by IBM's licence terms.

## 4. Other JCC properties and behaviours relevant to z/OS (docs)

From the [z/OS properties page](https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_r0052040.html) and the [common properties page](https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_r0052607.html):

- `currentPackageSet` (default NULLID for type 4, overrides `jdbcCollection`) and `currentPackagePath`: select the package collection. Seen on the wire as the PKGNAMCSN collection.
- `encryptionAlgorithm`: 2 = AES-256, the default from 4.33; 1 = DES before that. Only for `securityMechanism` 7 or 9. This explains 4.38 trying SECMEC 9 with ENCALG 2 while 4.32 sent SECMEC 3.
- `enableRowsetSupport` (default NOT_SET): type 4 to z/OS uses multi-row FETCH only for scrollable cursors when `useRowsetCursor=true` (the default). The emulator needs rowset (QRYROWSET) support only for scrollable cursors. Not tested.
- `enableMultiRowInsertSupport` (default true): batched INSERT to z/OS uses multi-row INSERT. Not tested; expect EXCSQLSTT with NBRROW and multiple SQLDTA rows.
- `enableExtendedDescribe` (default asks for extended describe): JCC sends TYPSQLDA 4 on PRPSQLSTT to every server.
- `clientApplicationInformation` / `clientAccountingInformation`: at most 255 bytes. On z/OS they set CURRENT CLIENT_APPLNAME / ACCTNG, carried by `SET CLIENT …` (§1.3).
- `statementConcentrator`: not used on z/OS unless set.
- `sessionTimeZone`, `queryAcceleration`, `clientApplcompat` (z/OS V12R1M501+): set special registers, expected to arrive as EXCSQLSET strings (Guess).
- Not documented on these pages, or not checked: `sendDataAsIs`, `progressiveStreaming` and `queryDataSize` limits, `enableSysplexWLB` (needs SRVLST / sysplex member lists in ACCRDBRM and is out of scope for a single emulator), `decimalSeparator`, `timestampFormat`.
- [DB2Binder](https://www.ibm.com/support/knowledgecenter/SSEPEK_12.0.0/java/src/tpc/imjcc_r0023708.html): default `-size 3`. It binds 4 isolations × 2 holdabilities × size packages, plus 1 static package (25 by default), into `-collection` (default NULLID). `-keepdynamic` and `-action drop` are z/OS only. The page does not list the names; the wire shows `SYSLHxyy` / `SYSSTAT` in use.

## 5. LUW baseline, JCC 4.38.7 → Db2 11.5.8

Trace: `jcc-luw-baseline-4.38.txt`.

- **Connect:** EXCSAT+ACCSEC(9, AES), then ACCSEC(3)+SECTKN, then SECCHK+ACCRDB(QTDSQLASC).
  - The reply carries ACCRDBRM (QTDSQLX86, 1208/1200/1208/XML 1208) and a connect SQLCARD whose tokens hold the CCSID, the user, the database and `QDB2/LINUXX8664`.
  - LUW grants AGENT 10, SQLAM 10, UNICODEMGR 0, RDB 8, SECMGR 10, CMNTCPIP 8.
- **First statement:** chained with EXCSQLSET `SET CLIENT WRKSTNNAME '127.0.0.1'` (SYSSH200, section 65).
- **Every reply** carries MONITORRD.
- **Query:** PRPSQLSTT+SQLATTR('FOR READ ONLY')+SQLSTT+OPNQRY. The reply chain is SQLDARD, OPNQRYRM, QRYDSC, QRYDTA, ENDQRYRM, SQLCARD(+100).

## 6. How db2-node's README assumptions fare

| README assumption | JCC evidence |
| --- | --- |
| HFP floats when TYPDEFNAM is QTDSQL370; integers big-endian | **Supported**: same rule as JCC (§1.1) |
| The driver always sends its own representation and the server converts | **Supported in principle**: JCC does the same, but with QTDSQLASC (big-endian), not X86 (§1.5) |
| Statement text in `_m` as UTF-8 even on non-Unicode servers | **Supported**: JCC does exactly this |
| SQLCA text uses the SBC CCSID; tokens in either slot | **Supported, with a refinement**: JCC uses MBC for `_m` and SBC for `_s` (§1.7) |
| Non-ISO DATE/TIME may arrive | **Consistent**: JCC parses them |
| The same package names (`SYSSHxyy`, 65 sections) on z/OS | **Contradicted for JCC**: JCC uses `SYSLHxyy` (385 sections) on z/OS, but SYSSH on IBM i (§1.2) |
| `packageCollection` / `CURRENTPACKAGESET` replaces the collection only | **Supported** (§1.4) |
| Client info on z/OS needs `WLM_SET_CLIENT_INFO`; `SET CLIENT` is LUW-only | **Contradicted**: JCC sends `SET CLIENT …` in EXCSQLSET to z/OS (§1.3) |
| "SQLCODE message text on z/OS" not handled | JCC's answer is `SYSIBM.SQLCAMESSAGE`, opt-in through `retrieveMessagesFromServerOnGetMessage` |
| `PRDID` DSN means z/OS | **Supported**. Server class `DB2` / `QAS`, product name without the Q |
