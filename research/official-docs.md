# Db2 for z/OS (and IBM i) on the DRDA wire: what the public documentation says

Research notes for (a) a DRDA-level Db2 for z/OS emulator and (b) the z/OS paths
of `db2-node` (/home/user/db2-node). Sources are IBM Docs (Db2 for z/OS 10-13, IBM i,
Db2 LUW client docs), IBM's "Reference for Remote DRDA Requesters and Servers"
books for DB2 V8 and V9 for z/OS (the last editions of that book; the content was
not republished for Db2 10-13), Open Group DRDA tables of contents, Oracle's DRDA
provider docs, and Apache Derby source. A third-party open-source driver's changelog
(gurungabit/db2-node, written against a live z/OS system) is cited separately as
**non-official field reports**.

Confidence: **High** = an IBM/Open Group page says it directly. **Medium** = follows
from official statements, or an older (V8/V9) IBM book says it and nothing newer
contradicts it. **Low / guess** = inference, or third-party only. Each claim is marked.

Access limits during this research: the Open Group DRDA PDFs (pubs.opengroup.org)
could only be read up to their first ~100k characters (tables of contents and early
chapters). The per-TYPDEFNAM environment tables (DRDA V4 Vol 1, Table 5-20 "Complete
Set of Late Environmental Descriptors for QTDSQL370", p. 397) and the FD:OCA numeric
type registry (Vol 2, section 4.3.3.3) were **not** readable. Statements about
FD:OCA codes below are therefore marked as unverified.

---

## 1. Findings that change db2-node

Ranked by how likely each is to break a real z/OS connection.

### 1.1 IBM's recommended z/OS security setting rejects both mechanisms db2-node implements (High)

- `TCPALVER=SERVER_ENCRYPT` (IBM's recommended value) needs an **AES**-encrypted
  password, or a connection that arrives on an AT-TLS port (SECPORT). Clear-text
  passwords are refused unless the network secures the connection. The doc calls DES
  "insecure", and DES does not count as encryption for this setting.
  [TCPALVER](https://www.ibm.com/docs/en/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_tcpalver.html),
  [TCP/IP connection processing (Db2 13)](https://ibm.com/docs/en/SSEPEK_13.0.0/seca/src/tpc/db2z_tcpipconnectprocess.html)
- `TCPALVER=NO` (or `SERVER`) is still the **default**. It accepts clear and encrypted
  passwords, PassTickets and Kerberos. `YES`/`CLIENT` also accepts a user ID alone. (Same page.)
- db2-node implements only `USRIDPWD` (3) and `EUSRIDPWD` (9) **with DES**
  (`src/session/auth/eusridpwd.ts`). So on a `SERVER_ENCRYPT` subsystem without TLS, the
  driver cannot authenticate. Over TLS to a SECPORT, `USRIDPWD` works. That matches the
  driver's `auto` choice inside TLS.
- Db2 for z/OS as a server accepts 256-bit AES and 56-bit DES. AES needs ICSF. "If the
  client persistently tries to use AES and it can't, the connection is rejected."
  [Sending encrypted passwords](https://www.ibm.com/docs/en/SSEPEK_10.0.0/seca/src/tpc/db2z_sendencryptedpwfrompc.html)
- IBM JCC 4.33+ (Db2 11.5.9) defaults to `securityMechanism=9` with `encryptionAlgorithm=2`
  (AES-256). It falls back to 3 if the server lacks 9 or ICSF is down.
  [JCC security (z/OS 12)](https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_cjvjcsec.html),
  [securityMechanism keyword](https://www.ibm.com/docs/en/SSEPGG_11.5.0/com.ibm.swg.im.dbclient.config.doc/doc/r_dsd-config_securitymechanism.html),
  [IBM blog on JCC 4.33](https://community.ibm.com/community/user/blogs/paul-mcwilliams1/2023/11/16/ibm-data-server-driver-jdbc-v433-more-secure)
- An ICSF failure on the server shows up at the client as `-30082` reason 15
  `SECURITY_FAILURE` with `:0A`, and in the server log as DSNL030I with reason 00F30085.
  [APAR PM16903](https://www.ibm.com/support/pages/apar/PM16903)
- **The AES wire format was not found in any official source available here.** DRDA adds
  ACCSEC parameters ENCALG and ENCKEYLEN and SECMGR level 9. The non-official driver's
  notes describe how IBM JCC does it: a 64-byte Diffie-Hellman token instead of 32
  bytes, an AES-256 key derived from the shared secret, and the IV taken from the server's
  SECTKN. It also offers SECMEC 7 (encrypted password only) with AES.
  [gurungabit README](https://raw.githubusercontent.com/gurungabit/db2-node/main/crates/db2-napi/README.md)
  (Low: third-party).
- **Change:** implement AES for SECMEC 9 (and probably 7). Until then, document that
  `SERVER_ENCRYPT` subsystems need TLS to a SECPORT with `USRIDPWD`.

### 1.2 Character data arrives in several CCSIDs per session; ACCRDBRM's CCSIDs are not enough (High)

- The **catalog is Unicode** (UTF-8) since V8. DRDA is "receiver makes right": the
  requester converts catalog data read over DRDA, and the host converts INSERT/UPDATE
  data. FOR BIT DATA is never converted.
  [V8 Unicode white paper](https://public.dhe.ibm.com/software/data/db2/zos/presentations/migration/v8-unicode2-whitepaper-2004.pdf)
  (pp. 2, 6)
- `SYSIBM.SYSDUMMY1` is **EBCDIC** (table space SYSEBCDC) while "other catalog tables are
  in Unicode table spaces".
  [SYSDUMMY1](https://www.ibm.com/support/knowledgecenter/en/SSEPEK_12.0.0/cattab/src/tpc/db2z_sysibmsysdummy1table.html).
  So `SELECT IBMREQD FROM SYSIBM.SYSDUMMY1` and `SELECT NAME FROM SYSIBM.SYSTABLES` return
  text in different CCSIDs on the same connection.
- Unicode tables use **CCSID 367** for SBCS columns (`FOR SBCS DATA`), **1208** for mixed
  columns (the default subtype), and **1200** for GRAPHIC/VARGRAPHIC/DBCLOB. These are fixed.
  [Unicode CCSIDs](https://www.ibm.com/docs/SSEPEK_13.0.0/char/src/tpc/db2z_unicodeccsid.html),
  [Subsystem CCSIDs](https://www.ibm.com/docs/en/SSEPEK_12.0.0/char/src/tpc/db2z_subsystemccsids.html)
  (USCCSID 367, UMCCSID 1208, UGCCSID 1200).
- With `MIXED DATA = NO` (the default), "the mixed and graphic CCSIDs are set to 65534" in
  DSNHDECP. [EBCDIC CCSID field](https://www.ibm.com/docs/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_sccsid.html)
  Whether ACCRDBRM's TYPDEFOVR then carries 65534, 0, or no CCSIDMBC/CCSIDDBC at all is
  **not documented** (open question).
- **Change:** db2-node already reads MDD/SDA overrides. It also needs:
  - a codec for 367 (7-bit ASCII);
  - CCSIDMBC/DBC values of 65534 (and 0) treated as "no mixed/graphic CCSID", not as unknown;
  - per-column CCSIDs from QRYDSC (or SQLDARD's SQLCCSID when no override is present),
    with UTF-8 expected for catalog queries even on an EBCDIC subsystem.

  How z/OS marks Unicode columns in QRYDSC (MDD/SDA, or by switching the whole reply's
  TYPDEFOVR) is not documented in any source available here (Medium: inference).

### 1.3 SQLDARD/SQLCA layout is hard-coded to SQLAM 10; z/OS may negotiate lower (High impact, Medium confidence)

- DB2 9 for z/OS lists its manager levels as SQLAM 3-8, AGENT 3-7, RDB 3-8, SECMGR 5-8,
  CMNTCPIP 5-8, SYNCPTMGR 5-7, XAMGR 7, RSYNCMGR 5. **There is no row for CCSIDMGR or
  UNICODEMGR.**
  [DB2 9 Remote DRDA Reference, SC18-9853 (dsnudk10.pdf)](https://publib.boulder.ibm.com/epubs/pdf/dsnudk10.pdf)
  (Table "DDM manager levels"). DB2 V8 listed SQLAM 3-7 and SECMGR 5-7
  ([dsnudj11.pdf](https://publibfp.dhe.ibm.com/epubs/pdf/dsnudj11.pdf)). No equivalent
  table for Db2 10-13 was found; the levels have certainly risen since V9.
- db2-node asks for SQLAM 11 (`src/session/handshake.ts`) but parses SQLDARD with fixed
  SQLAM 10 additions (`src/protocol/sql/sqldard.ts`): 8 bytes after SQLCCSID, an extra
  short in SQLDXGRP, and 3 extra strings in SQLDHGRP. If z/OS answers EXCSATRD with
  SQLAM 8 or 9, those fields are absent and the "parse must end exactly" check throws on
  every describe.
- **Change:** choose the SQLDARD (and SQLCAXGRP, SQLSTT) layout from the SQLAM level the
  server returned in EXCSATRD, not from LUW captures.
- The non-official driver's changelog has many z/OS SQLDARD fixes ("decode standard z/OS
  SQLDARD descriptors", "recover z/OS SQLDARD column names from padded descriptor tables",
  "scan z/OS SQLDOPTGRP names"). That is consistent with a layout difference.
  [CHANGELOG](https://raw.githubusercontent.com/gurungabit/db2-node/main/crates/db2-napi/CHANGELOG.md)
  (Low).

### 1.4 UNICODEMGR is probably not negotiated, so DDM strings are EBCDIC 500 (Medium)

- No UNICODEMGR in the V9 manager table (above). The non-official driver uses "standard
  IBM-500" credentials for z/OS, "UTF-8 when UNICODEMGR=1208 is negotiated, otherwise
  DRDA's default CCSID 500", and changelogs "use z/OS EBCDIC package names" (Low).
- IBM i uses CCSID 500 for DRDA "control information" (collection, table, package
  names). [IBM i server support](https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_74/ddp/rbal1serversupport.htm)
- db2-node already falls back to 500 when UNICODEMGR is absent (`negotiatedDdmCcsid`).
  This is **confirmed as the right design**. The z/OS path must be tested with
  EBCDIC-500 RDBNAM, PKGNAMCSN, user ID and password bytes.

### 1.5 REAL/DOUBLE from z/OS are IBM hexadecimal floating point (Medium-High; the DRDA table itself was not read)

- Oracle's DRDA server documentation: "In DB2 z/OS the floating point types (REAL, FLOAT,
  DOUBLE and DOUBLE PRECISION) are IBM HEX floating point. In DB2/400 and DB2 LUW ...
  IEEE." It gives the HFP range (max about 7.2E+75; no Infinity or NaN).
  [Oracle DRDA datatype support](https://docs.oracle.com/en/database/oracle/oracle-database/19/drdas/datatype-support-and-conversion.html)
- Db2 for z/OS DDF reason **00D35E18**: a "floating point conversion error" converting an
  8-byte float "from 80x86 format to System/370 format". So z/OS converts incoming IEEE
  floats to S/370 itself (receiver makes right).
  [00D35E18](https://www.ibm.com/docs/SSEPEK_12.0.0/codes/src/tpc/00d35e18.html)
- IBM i: "Db2 for i sends data in z/OS format ... the IBM i database management system
  converts it". Receivers convert numbers, so senders send their native form.
  [DRDA and CDRA support](https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_72/ddp/rbal1drdacdra.htm)
- DB2 9 server rules: basic floats (LIDs X'08'-X'0D') "are not supported for TYPDEFNAM
  QTDSQLVAX. All other TYPDEFNAMs are supported." So z/OS accepts IEEE from
  QTDSQLX86/QTDSQLASC requesters. db2-node can keep sending QTDSQLX86 floats.
  ([dsnudk10.pdf](https://publib.boulder.ibm.com/epubs/pdf/dsnudk10.pdf))
- Floating-point host variables on z/OS can be S/390 (hex) or IEEE in the host language
  (the `FLOAT` precompiler option). That concerns local programs, not the DRDA form.
  [Numeric data types](https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_numbersintro.html)
- Wireshark names QTDSQL370 "System/390 SQL type definition" and QTDSQLASC "General
  ASCII Big Endian".
  [packet-drda.c](https://github.com/wireshark/wireshark/blob/master/epan/dissectors/packet-drda.c)
- **Verdict:** `hexFloat` when TYPDEFNAM is QTDSQL370 is supported by every source found
  and contradicted by none. Not settled: whether z/OS would ever answer with a TYPDEFNAM
  other than QTDSQL370, and whether a per-column SDA can mark a float as IEEE.
  db2-node's decoder already follows the FD:OCA type, so an SDA override would only need
  a representation code (unverified FD:OCA codes; see section 4.2).

### 1.6 DATE/TIME may come in the server's installation format (High: confirms db2-node's defensive parsing)

- "With DRDA access, the server returns date and time host variables in the format defined
  at the server." Use `CHAR(expr, ISO)` to get another format.
  [Restrictions on local datetime formats](https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_datetimerestrictions.html)
- The `DATE`/`TIME` DECP values are ISO, USA, EUR, JIS or LOCAL; the **default is ISO**.
  [DATE FORMAT](https://www.ibm.com/docs/en/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_date.html)
  The `DATE`/`TIME` bind options default to the DECP value.
  [BIND DATE option](https://ibm.com/docs/en/SSEPEK_12.0.0/comref/src/tpc/db2z_bindoptdate.html)
- The packages that serve dynamic SQL are bound from a client. LUW `BIND ... DATETIME DEF`
  (the default) is "mapped to ISO" when the server does not support DEF.
  [LUW BIND command](https://www.ibm.com/docs/SSEPGG_11.5.0/com.ibm.db2.luw.admin.cmd.doc/doc/r0001935.html)
  So formats depend on bind options and the subsystem default (unsettled; ISO is most
  likely).
- **LOCAL** formats come from a site exit routine and cannot be parsed generically.
  db2-node should pass unknown shapes through, not throw.
- ISO and EUR TIME are `hh.mm.ss`, USA is `hh:mm AM`, JIS is `hh:mm:ss`; seconds may be
  omitted on input. [String representations](https://www.ibm.com/docs/en/SSEPEK_12.0.0/sqlref/src/tpc/db2z_datetimestringrepresentation.html)
  The regexes in `src/types/datetime.ts` match these.

### 1.7 Client info: z/OS accepts `SET CLIENT ...` statements in EXCSQLSET (Medium: V8 book)

- The DB2 V8 Remote DRDA Reference describes client information sent as EXCSQLSET with
  SQLSTT objects holding `SET CLIENT USERID '...'`, `SET CLIENT WRKSTNNAME '...'`,
  `SET CLIENT APPLNAME '...'`, `SET CLIENT ACCTNG '...'`. V8 limits were 16/18/32/255
  characters. It also notes PRDDTA in ACCRDB as the connect-time accounting route
  (code point X'2104' sets).
  [dsnudj11.pdf](https://publibfp.dhe.ibm.com/epubs/pdf/dsnudj11.pdf)
- In Db2 12, `CURRENT CLIENT_USERID` is VARCHAR(255). Values set through APIs are cut to
  128 bytes, and the default for remote connections is the primary authorization ID.
  [CURRENT CLIENT_USERID](https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_currentclientuserid.html)
- `SYSPROC.WLM_SET_CLIENT_INFO(userid, wrkstnname, applname, acctstr)` takes four
  VARCHAR(255) values. NULL means unchanged and an empty string resets the value. It is
  not under transaction control.
  [WLM_SET_CLIENT_INFO](https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_sp_wlmsetclientinfo.html)
- **Partly contradicts the README** ("`SET CLIENT ...` is LUW syntax; z/OS ... use
  `WLM_SET_CLIENT_INFO`"). The EXCSQLSET form is the DRDA-native route, and IBM clients
  use it.

### 1.8 ACCRDBRM from z/OS omits PKGDFTCST, RDBINTTKN and USRID (Medium-High: V8 and V9 books agree)

- The server always supplies PRDID, SRVDGN, SVRCOD, TYPDEFNAM and TYPDEFOVR. It may supply
  CRRTKN, IPADDR, SRVLST and (V9) TRUST. It does **not** supply PKGDFTCST, RDBINTTKN,
  SNAADDR or USRID. ([dsnudk10.pdf](https://publib.boulder.ibm.com/epubs/pdf/dsnudk10.pdf),
  [dsnudj11.pdf](https://publibfp.dhe.ibm.com/epubs/pdf/dsnudj11.pdf))
- Consequences for db2-node:
  - `interruptToken` is always undefined, so INTRDBRQS cancel cannot work on z/OS.
    Document it, and don't treat a missing token as an error.
  - The package default CCSID must not depend on PKGDFTCST.
  - The current code already treats both as optional (`src/protocol/commands/accrdb.ts`).

### 1.9 Query blocks: z/OS sends only flexible blocking; some cursors are not blocked (Medium-High)

- "As a server, DB2 supports (sends) only flexible blocking" (V8). V9 adds: flexible
  blocking only when the requester is at SQLAM 7 or higher. QRYBLKSZ is required on
  OPNQRY, CNTQRY and EXCSQLSTT. QRYROWSET is optional on CNTQRY. ENDQRYRM can come from
  OPNQRY, CNTQRY and EXCSQLSTT.
  ([dsnudj11](https://publibfp.dhe.ibm.com/epubs/pdf/dsnudj11.pdf), [dsnudk10](https://publib.boulder.ibm.com/epubs/pdf/dsnudk10.pdf))
- Block fetch is used only for cursors that do not update or delete. Ambiguous cursors
  (no FOR READ ONLY / FOR UPDATE, in a package that uses PREPARE) are blocked only with
  CURRENTDATA(NO). Updatable cursors are not blocked.
  [Enabling block fetch](https://www.ibm.com/support/knowledgecenter/SSEPEK_12.0.0/perf/src/tpc/db2z_ensureblockfetch.html)
  So db2-node will meet OPNQRYRM with QRYPRCTYP = FIXROWPRT (one row per CNTQRY) when a
  dynamic SELECT lacks FOR READ ONLY and the package has CURRENTDATA(YES). It parses
  QRYPRCTYP; the per-row loop should be tested.
- Fast implicit close: with limited block fetch, no LOBs, a non-scrollable cursor, and
  either no hold or KEEPDYNAMIC(YES), Db2 closes the cursor after the last rows are sent.
  [Fast implicit close](https://www.ibm.com/docs/SSEPEK_12.0.0/perf/src/tpc/db2z_fastimplicitclose.html)
- EXTRASRV (the cap on extra query blocks, MAXBLKEXT): range 0-100, default 100. Values
  other than the default are deprecated and removed in Db2 13.
  [EXTRASRV](https://www.ibm.com/docs/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_extrasrv.html)

### 1.10 Smaller confirmations and corrections

- **PRDID** format `pppvvrrm`; `DSN` = z/OS, `QSQ` = IBM i, `SQL` = LUW (LUW may add a
  fix-pack digit, e.g. `SQL110122`). The example `DSN11015` is "Db2 for z/OS Version 11 in
  new-function mode".
  [DatabaseMetaData product identifiers](https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_c0053013.html).
  Confirms `productFamily()`. `productVersion()` returns 9-character LUW ids unparsed
  (minor). Db2 13 also has a 10-character `SYSIBM.PRODUCTID_EXT` (`DSN1301505`), which is
  not the DRDA PRDID. [PRODUCTID_EXT](https://www.ibm.com/docs/en/SSEPEK_13.0.0/sqlref/src/tpc/db2z_bigv_productidext.html)
- **SRVCLSNM** for Db2 for z/OS: an APAR shows the server class name `QDB2` (length 4).
  [PM09349](https://www.ibm.com/support/pages/apar/PM09349) (Medium for EXCSATRD: the APAR
  is about GET DIAGNOSTICS). With `QDB2` (no slash), `connectSqlcaCodec` picks EBCDIC and
  `classIsLittleEndian` says big-endian. Both are correct.
- **Location name (RDBNAM):** 1-16 characters, A-Z, 0-9 and `_`, starting with a letter;
  default `LOC1`. [DB2 LOCATION NAME](https://www.ibm.com/docs/SSEPEK_13.0.0/inst/src/tpc/db2z_ipf_db2locationname.html)
  db2-node pads RDBNAM to 18 bytes (DRDA fixed form); this fits.
- **XML:** a z/OS server "sends only XMLSEE with a UTF-8 CCSIDXML".
  ([dsnudk10](https://publib.boulder.ibm.com/epubs/pdf/dsnudk10.pdf)) db2-node maps XML to
  mixed-CCSID LOB; it should decode as UTF-8 whatever the session CCSIDs are.
- **DECFLOAT:** supported from SQLAM 8, "independent of machine type" (dsnudk10). This
  agrees with db2-node's big-endian DPD decoding.
- **BIGINT:** V8 converted an 8-byte integer from a requester to DECIMAL(19,0) before
  processing (dsnudj11). Harmless for reads.
- **SQLCA text:** `SQLERRP` always starts with `DSN`; on errors it may hold the module
  name. `SQLERRMC` is up to 70 bytes of `X'FF'`-separated tokens, possibly truncated.
  [SQLCA fields](https://www.ibm.com/support/knowledgecenter/SSEPEK_12.0.0/sqlref/src/tpc/db2z_descriptionofsqlcafields.html)
- **Message text:** the server sends none. IBM clients call stored procedures: JCC needs
  `SYSIBM.SQLCAMESSAGE`, installed by DSNTIJRT into the WLM environment DSNWLM_GENERAL
  ([JCC stored procedures](https://www.ibm.com/support/knowledgecenter/SSEPEK_12.0.0/java/src/tpc/imjcc_jccenablespsandtables.html)).
  `SYSPROC.GET_MESSAGE` (XML in and out, en_US only) is the documented SQL procedure
  ([GET_MESSAGE](https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_sp_getmessage.html)).
  Both may be absent or fail (e.g. `SQL0471N` reason 00E7900C when the WLM environment is
  down; [IBM note](https://www.ibm.com/support/pages/node/410555)). db2-node should build
  its own text from SQLCODE and tokens, and offer a server lookup only as an option.
- **CURRENT SCHEMA** equals CURRENT SQLID until `SET SCHEMA` is issued; it qualifies
  unqualified names in dynamic SQL.
  [CURRENT SCHEMA](https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_currentschema.html)
  `SET SCHEMA` works on z/OS.

---

## 2. Emulator requirements

A list of wire behaviours to reproduce. "Config" means a setting the emulator should
expose, because real subsystems differ.

### 2.1 EXCSAT -> EXCSATRD
- `SRVCLSNM` = `QDB2` (Medium). `SRVRLSLV` = PRDID-style `DSN12015` / `DSN13015` (guess
  that SRVRLSLV mirrors PRDID). `SRVNAM` and `EXTNAM`: any short string; the format is not
  documented (guess: subsystem id / address-space name).
- `MGRLVLLS`: answer each requested manager with min(requested, supported). Config the
  supported maxima, e.g. AGENT 7..10, SQLAM 8..11, RDB 8..12, SECMGR 8..9, CMNTCPIP
  5..8, SYNCPTMGR 7, XAMGR 7. V9 values are documented (section 1.3); Db2 12/13 values
  are guesses.
- **Default: do not return UNICODEMGR** (or return 0). All DDM character parameters
  (RDBNAM, PRDID, TYPDEFNAM, SRVCLSNM, user ID, password, PKGNAMCSN) are then CCSID 500
  EBCDIC (Medium). Config: allow UNICODEMGR=1208 for comparison.
- Encoding these strings in UTF-8 when UNICODEMGR was not agreed is a client bug the
  emulator should expose.

### 2.2 ACCSEC / SECCHK
- Config `tcpalver`: `NO` (default), `SERVER_ENCRYPT`, `YES`.
  - NO: accept SECMEC 3, 4 (refuse with SECCHKCD if the user ID alone is not allowed),
    7, 9 (DES or AES).
  - SERVER_ENCRYPT: accept only AES-encrypted 7/9/12/13, or any mechanism on a "TLS
    port". Refuse 3 and DES-9.
  - YES: also accept 4.
  - Never accept 6 (USRSBSPWD). Accepted list per
    [dsnudk10](https://publib.boulder.ibm.com/epubs/pdf/dsnudk10.pdf): 3, 4, 5, 7, 9,
    X'0A', X'0B', X'0C', X'0D', X'0E'.
- When the requested SECMEC is not acceptable, ACCSECRD returns the list of acceptable
  SECMECs (DRDA rule; z/OS ordering unknown, guess the preferred one first).
- SECTKN: 32 bytes for DES-DH (DRDA 256-bit prime, as db2-node and Derby implement).
  64 bytes for AES (Low: third-party).
- Failures: SECCHKRM with SVRCOD 8 and a SECCHKCD (e.g. X'0A' security violation,
  X'0F' password invalid, X'13' user ID invalid, X'0E' password expired: DRDA values,
  not checked against IBM text here). The requester turns this into SQLCODE -30082 with
  a reason; z/OS logs DSNL030I with an 00F3xxxx reason (e.g. 00F30085 crypto,
  [00F30087](https://ibm.com/docs/SSEPEK_13.0.0/codes/src/tpc/00f30087.html) RACF ID or
  password not verified).

### 2.3 ACCRDB -> ACCRDBRM
- If `RDBNAM` (blank-trimmed) is not the configured location name (1-16 characters, see
  section 1.10), answer RDBNFNRM (the requester shows -30061).
- ACCRDBRM fields:
  - SVRCOD 0, PRDID `DSN12015`, TYPDEFNAM `QTDSQL370`.
  - TYPDEFOVR: CCSIDSBC = config SCCSID (37 US; 1047, 273, 500, 285, 297, 1140 and similar
    also common). With MIXED=NO, CCSIDMBC/CCSIDDBC are 65534, 0 or absent (**unknown; make
    all three selectable**). With MIXED=YES, e.g. 939/300 or 1390/16684 (Japanese),
    933/834 (Korean), 935/837 (Simplified Chinese), 937/835 (Traditional Chinese).
  - CRRTKN echoed (or generated when absent). SRVDGN optional.
  - Do **not** send PKGDFTCST, RDBINTTKN or USRID (section 1.8).
- The server keeps the requester's TYPDEFNAM/TYPDEFOVR for decoding parameter data
  (SQLDTA) and statement text (SQLSTT). It sends its own data in QTDSQL370 regardless
  (receiver makes right).

### 2.4 Data the emulator sends (QRYDTA, SQLCARD, SQLDARD)
- Integers: big-endian two's complement.
- REAL/DOUBLE: IBM HFP. 4-byte: sign bit, 7-bit excess-64 base-16 exponent, 24-bit
  fraction. 8-byte: 56-bit fraction. No NaN or Infinity; range about 5.4E-79 to 7.2E+75.
  Normalized (first hex digit of the fraction nonzero), zero all-zero bytes.
- DECIMAL: packed, sign nibble X'C' positive, X'D' negative (X'F' also seen from
  unsigned sources; db2-node accepts C/F/D/B).
- DECFLOAT: IEEE 754-2008 decimal64/decimal128, DPD, big-endian.
- DATE/TIME: character data in the SBCS CCSID, in the configured format (ISO default;
  config USA/EUR/JIS). TIMESTAMP is `yyyy-mm-dd-hh.mm.ss[.f{0..12}]`, length 19 for
  precision 0, else 20+p. TIMESTAMP WITH TIME ZONE appends `+hh:mm`.
  [String representations](https://www.ibm.com/docs/en/SSEPEK_12.0.0/sqlref/src/tpc/db2z_datetimestringrepresentation.html)
- Character columns:
  - Columns of EBCDIC tables are in the SCCSID/MCCSID/GCCSID of ACCRDBRM.
  - Columns of Unicode tables (including **every catalog table except SYSDUMMY1**) use
    367/1208/1200. Describe them with MDD/SDA overrides in QRYDSC (Medium: the mechanism
    is inferred) and with SQLCCSID in SQLDARD.
  - FOR BIT DATA is CCSID 65535 / binary types.
  - EBCDIC mixed data uses SO/SI (X'0E'/X'0F') around DBCS runs (standard EBCDIC mixed
    encoding).
- SQLTYPEs in SQLDARD (from
  [assembler equivalents](https://www.ibm.com/docs/SSEPEK_12.0.0/apsg/src/tpc/db2z_equivalentassemblerdatatypes.html)):

  | Type | SQLTYPE | Type | SQLTYPE |
  | --- | --- | --- | --- |
  | SMALLINT | 500 | INTEGER | 496 |
  | BIGINT | 492 | DECIMAL | 484 (SQLLEN p,s) |
  | FLOAT | 480 (len 4/8) | DECFLOAT | 996 (8/16) |
  | CHAR | 452 | VARCHAR | 448 (456 long) |
  | GRAPHIC | 468 | VARGRAPHIC | 464 (472 long) |
  | BINARY | 912 | VARBINARY | 908 |
  | ROWID | 904 (len 40) | BLOB/CLOB/DBCLOB | 404/408/412 |
  | locators BLOB/CLOB/DBCLOB | 960/964/968 | result set locator | 972 |
  | DATE / TIME / TIMESTAMP | 384 / 388 / 392 | XML | 988 |
  | TIMESTAMP WITH TIME ZONE | 2448 | | |

  The DRDA (FD:OCA) type code for TIMESTAMP WITH TIME ZONE is not in the Open Group
  DRDA V4 standard, Apache Derby's DRDAConstants, or dsnudk10 (Db2 10). The emulator
  uses X'B2' (Guess) and sends the value as a fixed-length SBCS string in the form
  above. A JCC black-box check was tried but JCC could not read results from the
  emulator posing as LUW, so the code is unconfirmed.

  Nullable = +1. DATE/TIME/TIMESTAMP, XML and TIMESTAMP WITH TIME ZONE codes are
  standard Db2 values, not on that page.
- XML results: XMLSEE, UTF-8 only.
- SQLCA (SQLCAGRP):
  - SQLERRP `DSN` + module, e.g. `DSNXRRC` style names (guess on specific module names).
  - SQLERRMC tokens joined by X'FF', max 70 bytes.
  - SQLERRD(3) = row count for DML. SQLERRD(5) = syntax error position for PREPARE/EXECUTE
    IMMEDIATE.
  - SQLWARN1 = `N`/`S` after OPEN (non-scrollable/scrollable). SQLWARN5 after OPEN =
    `1`/`2`/`4` (read-only/deletable/updatable).
  - SQLERRD(1) of a requester-side DRDA exception holds the 00D3xxxx reason; on the
    server side it goes into SRVDGN.
    [DRDA exception reason codes](https://www.ibm.com/docs/SSEPEK_12.0.0/trbshoot/src/tpc/db2z_trbshootdrdaexceptconditionreasoncode.html)

### 2.5 Statement flow
- Packages: keep a set of "bound" (collection, package, token). Default: none bound, or
  only a configured collection.
  - A PKGNAMCSN for an unbound package gets SQLCODE **-805** (SQLSTATE 51002).
    SQLERRMC = `location.collection.package.0xTOKEN` (as hex), plan name `DISTSERV`
    (guess for remote threads), and reason code `02`/`03`, separated by X'FF'. Remote
    threads run under plan DISTSERV (well known; not re-verified here).
    [-805](https://www.ibm.com/support/knowledgecenter/SSEPEK_10.0.0/codes/src/tpc/n805.html?view=kc)
  - The CLI token is `SYSLVL01`; error text shows it as hex `5359534C564C3031`.
    [SQL0805N example](https://www.ibm.com/support/pages/sql0805n-package-nullidsyslh21e-was-not-found)
    The token is ASCII bytes even on z/OS, as captured in IBM's example.
  - CLI package names are SYSSHxyy / SYSSNxyy / SYSLHxyy / SYSLNxyy (x = isolation
    0-4 for NC/UR/CS/RS/RR, H/N = with/without hold, S = 65 sections, L = 385). Plus
    SYSSTAT. [CLI bind files](https://www.ibm.com/support/knowledgecenter/SSEPGG_11.1.0/com.ibm.db2.luw.apdv.cli.doc/doc/r0007866.html)
- PRPSQLSTT/DSCSQLSTT/OPNQRY/CNTQRY:
  - Answer SQLDARD at the negotiated SQLAM layout.
  - Use LMTBLKPRC for read-only cursors. Use FIXROWPRT for `FOR UPDATE` and for
    ambiguous cursors when config CURRENTDATA=YES.
  - End with ENDQRYRM + SQLCARD(+100), honouring QRYBLKSZ and MAXBLKEXT (cap 100).
  - Fast implicit close as in section 1.9.
- EXCSQLSET with `SET CLIENT USERID|WRKSTNNAME|APPLNAME|ACCTNG '...'` updates the
  CURRENT CLIENT_* registers. Also accept SET CURRENT PACKAGESET, SET SCHEMA, and SET
  CURRENT SQLID.
- Catalog stubs:
  - `SYSIBM.SYSDUMMY1` (one row, column IBMREQD CHAR(1) = 'Y', **EBCDIC**).
  - `SYSIBM.SYSTABLES` (NAME VARCHAR(128), CREATOR VARCHAR(128), TYPE CHAR(1) with
    T/V/A/G/M/..., DBNAME VARCHAR(24), TSNAME VARCHAR(24), ..., COLCOUNT SMALLINT, ...,
    **UTF-8**).
  - `SYSIBM.SYSCOLUMNS` (NAME, TBNAME, TBCREATOR, COLNO, COLTYPE, LENGTH, SCALE, NULLS,
    CCSID ...: standard; not re-verified).
  - [SYSTABLES](https://www.ibm.com/support/knowledgecenter/en/SSEPEK_12.0.0/cattab/src/tpc/db2z_sysibmsystablestable.html)
- Optionally: `SYSIBM.SQLCAMESSAGE` (message text) and the SQLTABLES/SQLCOLUMNS
  procedures, to emulate JCC's needs, or have them fail with SQLCODE -471 reason 00E7900C.

---

## 3. Topic notes

### 3.1 Connection flow details
- DRDA TCP port is conventionally 446; secure ports (SECPORT) are site-defined (common
  knowledge, not re-verified).
- RACF steps after authentication: APPL class (LU name), APPCPORT (port of entry `TCPIP`
  or security zone), then DSNR `ssnm.DIST`, the connection exit, and primary/secondary/
  SQL IDs. [TCP/IP connection processing](https://ibm.com/docs/en/SSEPEK_13.0.0/seca/src/tpc/db2z_tcpipconnectprocess.html)
- PassTickets travel as the password in USRIDPWD (DRDA-standard behaviour); under
  SERVER_ENCRYPT they need IRRSPK00 permission
  ([TCPALVER](https://www.ibm.com/docs/en/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_tcpalver.html)).
- JCC lists these mechanisms as supported by Db2 for z/OS: 3, 4, 7, 9, 11 (Kerberos),
  12, 13, 16, 18 (TLS client cert, type 4 only); 15 and 19 not.
  [JCC security](https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_cjvjcsec.html)

### 3.2 Data representation
- See sections 1.5 and 2.4. Not verified from the DRDA text: the exact FD:OCA type codes
  for HFP vs IEEE in late descriptors. Derby only knows X'48' "IEEE"
  ([Derby Typdef.java](https://github.com/apache/derby/blob/trunk/java/org.apache.derby.client/org/apache/derby/client/net/Typdef.java),
  [FloatingPoint.java](https://github.com/apache/derby/blob/trunk/java/org.apache.derby.client/org/apache/derby/client/am/FloatingPoint.java)).
  The FD:OCA registry (DRDA Vol 2 section 4.3.3.3) lists "IEEE binary floating point",
  "VAX binary floating point" and "System/390 hexadecimal floating point" as separate
  categories ([C912 FD:OCA](https://pubs.opengroup.org/onlinepubs/009608799/c912.pdf.saved),
  section 3.2.2).
- Derby's server accepted TYPDEFNAMs QTDSQL370, QTDSQL400, QTDSQLX86, QTDSQLASC,
  QTDSQLVAX and QTDSQLJVM (historical Derby `checkValidTypDefNam`, quoted in a public
  dataset), so a requester may send any of them.
- GRAPHIC in Unicode tables is UTF-16BE (1200). SQLLEN counts double-byte characters, so
  the byte length is 2 x SQLLEN
  ([assembler equivalents](https://www.ibm.com/docs/SSEPEK_12.0.0/apsg/src/tpc/db2z_equivalentassemblerdatatypes.html)).
- ROWID: SQLTYPE 904, length 40 (varying binary). db2-node maps DRDA X'1E'; whether z/OS
  describes ROWID as DRDA ROWID or VARBYTE was not found. The non-official driver
  "decode[s] ROWID as hex text" (Low).
- TIMESTAMP precision 0-12. Fraction digits come only from the length (db2-node already
  does this).

### 3.3 SQL flow
- RDBCMTOK on EXCSQLSTT is accepted by the z/OS server; DB2 as requester does not send
  it ([dsnudj11](https://publibfp.dhe.ibm.com/epubs/pdf/dsnudj11.pdf)).
- The monitoring reply (MONITOR / MONITORRD: server elapsed time) is supported by the
  server ([dsnudk10](https://publib.boulder.ibm.com/epubs/pdf/dsnudk10.pdf)).
- Scrollable cursors: z/OS returns row counts for some FETCH orientations (bookmarks)
  ([dsnudj11](https://publibfp.dhe.ibm.com/epubs/pdf/dsnudj11.pdf)). Out of scope for now.
- Not found in available sources: DYNDTAFMT behaviour, whether z/OS answers PRPSQLSTT of
  a non-query with SQLCARD rather than SQLDARD, and the exact SQLDXGRP contents. The
  driver's LUW-based behaviour is unconfirmed for z/OS.

### 3.4 Errors
- -805: see section 2.5. -204 (SQLSTATE 42704), -922 (authorization failure, connect
  phase), -30082 (security, client-generated from SECCHKRM), -30061 (RDB not found,
  from RDBNFNRM), -30073 (DDM parameter not supported, e.g. SECMGR level). For -30073
  see [IBM i QCCSID note](https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_74/ddp/rbal1apendixqccsid.htm)
  and [encrypted passwords page](https://www.ibm.com/docs/en/SSEPEK_10.0.0/seca/src/tpc/db2z_sendencryptedpwfrompc.html)
  ("DRDA security manager level 6 is not supported").
- 00D35xxx = DDF DRDA reason codes, sent in SRVDGN (server role).

### 3.5 Client info and special registers
See section 1.7. Also: `CURRENT CLIENT_USERID` defaults to the primary auth ID for
remote connections. CURRENT SQLID can be set only to an ID the user holds (secondary
IDs); CURRENT SCHEMA is independent after SET SCHEMA.

### 3.6 Catalog basics
See section 2.5. SYSTABLES.ENCODING_SCHEME is 'E' even when the table has a Unicode
column. Encoding is per table, and catalog tables are Unicode.

### 3.7 IBM i deltas (short)
- PRDID `QSQ` + vvrrm ([product ids](https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_c0053013.html)).
  TYPDEFNAM QTDSQL400: big-endian, IEEE floats. IBM i implements IEEE 754 single and
  double ([IBM i floating point](https://www.ibm.com/support/pages/node/642149)).
- Job CCSID 65535: for an unlike requester the server job "will be switched to use the
  job default CCSID" (from LANGID). Columns tagged 65535 are still not converted, i.e.
  binary. Errors to expect: -30073 / 58017 and -332 / 57017.
  [QCCSID](https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_74/ddp/rbal1apendixqccsid.htm)
- Control information (names) is in CCSID 500. A package name with variant characters
  may not be found. [IBM i server support](https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_74/ddp/rbal1serversupport.htm)
- Isolation NC ("No Commit", *NONE) exists on IBM i only. LUW's BIND says "not supported
  by Db2" (LUW) ([LUW BIND](https://www.ibm.com/docs/SSEPGG_11.5.0/com.ibm.db2.luw.admin.cmd.doc/doc/r0001935.html)).
  CLI package digit 0 = NC.
- Naming (*SQL vs *SYS), date/time and sort sequence are package options. Non-IBM-i
  clients pass them as DRDA generic bind options, e.g. `OS400NAMING SYSTEM`,
  `DATEOVERRIDE EUR`, `SORTSEQ JOBRUN`.
  [IBM i FAQ](https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_73/ddp/rbal1faquserofdb2connspecify.htm)
- NUMERIC on IBM i is zoned (SQLTYPE 488). That IBM i sends it zoned over DRDA (DRDA
  ZDECIMAL) is likely but was not confirmed here (guess). db2-node has a zoned decoder.

---

## 4. db2-node assumptions: verdicts

| Assumption (where) | Verdict | Source |
| --- | --- | --- |
| `PRDID` DSN = z/OS, QSQ = IBM i (`server-profile.ts`) | **Confirmed** | [product ids](https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_c0053013.html) |
| z/OS TYPDEFNAM is QTDSQL370, big-endian (README table) | **Confirmed in effect** (big-endian native, receiver makes right); the literal QTDSQL370 in ACCRDBRM is not shown in any readable official text | section 1.5 |
| QTDSQL370 means HFP REAL/DOUBLE (`hexFloat`) | **Supported** by Oracle DRDA doc, 00D35E18 and IBM i doc; not contradicted. The DRDA table text itself was not read | section 1.5 |
| The driver can always send QTDSQLX86 data; the server converts | **Confirmed** (z/OS supports all TYPDEFNAMs but VAX for floats; 00D35E18 shows conversion) | dsnudk10, 00D35E18 |
| Character data uses ACCRDBRM CCSIDs, with MDD/SDA per column | **Partly**: per-column CCSIDs are common (Unicode catalog vs EBCDIC SYSDUMMY1; 367/1208/1200). Needs a 367 codec and 65534 handling | section 1.2 |
| DDM strings: 500 unless UNICODEMGR=1208 | **Confirmed as needed**; z/OS likely never agrees to UNICODEMGR | section 1.4 |
| DATE/TIME in the install default (DSNHDECP) | **Confirmed possible** ("format defined at the server"). ISO is the default. LOCAL cannot be parsed | section 1.6 |
| SQLDARD layout = LUW SQLAM 10 | **At risk**: V9 is SQLAM 8; Db2 12/13 level unknown. Layout must follow the negotiated SQLAM | section 1.3 |
| Packages must be bound by a client; -805 otherwise; SYSLVL01, 65 sections | **Confirmed** | CLI bind files, -805 page |
| `SET CLIENT ...` is LUW-only; z/OS needs WLM_SET_CLIENT_INFO | **Contradicted (partly)**: z/OS accepts SET CLIENT in EXCSQLSET (V8 doc); WLM_SET_CLIENT_INFO also exists | section 1.7 |
| SQLCODE message text not available from z/OS | **Confirmed**; SQLCAMESSAGE / GET_MESSAGE procedures exist but may be missing | section 1.10 |
| `RDBINTTKN` gives cancel | **Not on z/OS**: the server does not supply RDBINTTKN | section 1.8 |
| EUSRIDPWD (DES) is the strong default outside TLS | **Contradicted for SERVER_ENCRYPT** sites: DES is refused; AES is required | section 1.1 |
| Location name up to 16, RDBNAM padded to 18 | **Confirmed** | location name page |
| SQLCA of a failed connect: EBCDIC unless SRVCLSNM starts `QDB2/` | **Consistent** with z/OS SRVCLSNM `QDB2` | PM09349 |
| DECFLOAT big-endian DPD | **Consistent** ("independent of machine type") | dsnudk10 |

## 5. Non-official field reports (gurungabit/db2-node, written against a live z/OS)

Sources: [CHANGELOG](https://raw.githubusercontent.com/gurungabit/db2-node/main/crates/db2-napi/CHANGELOG.md),
[README](https://raw.githubusercontent.com/gurungabit/db2-node/main/crates/db2-napi/README.md).
Low confidence: not official, and some entries look like workarounds for that driver's
own bugs. Treat them as hypotheses to test with the emulator:

- "omit RDBNAM from SECCHK for zOS"
- "send z/OS RDBNAM as the trimmed location-name length instead of an 18-byte padded value"
- "omit ACCRDB CRRTKN for z/OS hosts that reject 0x2135", which suggests z/OS validates
  CRRTKN format. Compare db2-node's random-hex token.
- "omit ACCRDB TYPDEFNAM/TYPDEFOVR by default for z/OS servers that reject type
  negotiation", and later "use JCC-compatible QTDSQLASC type definition negotiation". JCC
  appears to send QTDSQLASC to z/OS. db2-node sends QTDSQLX86 (little-endian), which the
  DB2 9 book says is supported.
- "use server-reported z/OS location name in package references", "use z/OS EBCDIC
  package names"
- "use z/OS SYSLVL02 package token" (differs from SYSLVL01: it may depend on the client
  version that bound the packages)
- "decode compact z/OS QRYDSC numeric row values as big-endian", "decode z/OS graphic row
  lengths as bytes"
- z/OS sometimes returned generated column names `COL1...` for expressions
- LOB/EXTDTA: z/OS keeps sending EXTDTA after the requested rows; a "frameDrainTimeout"
  workaround was needed because the end of a reply chain was hard to detect. Possibly
  that driver's own framing issue.
- Stale-section SQLCODEs -502/-514/-518 seen during CLOB reads.

## 6. Open questions (not settled by the public docs)

1. The SQLAM, AGENT, RDB and SECMGR levels Db2 12/13 return in EXCSATRD, and whether
   UNICODEMGR is ever returned.
2. TYPDEFOVR from a MIXED=NO subsystem: 65534, 0, or absent CCSIDMBC/CCSIDDBC?
3. How z/OS marks Unicode/catalog columns in QRYDSC: MDD/SDA per column, or a reply-level
   TYPDEFOVR change? Does it ever convert to the requester's CCSID instead?
4. The exact AES EUSRIDPWD exchange (ENCALG/ENCKEYLEN values, DH group, key derivation)
   from an official spec (DRDA V5 Vol 3 SECMGR level 9).
5. The z/OS SRVCLSNM/EXTNAM/SRVNAM/SRVRLSLV strings in EXCSATRD (only GET DIAGNOSTICS
   shows `QDB2`).
6. Date/time format of the NULLID CLI packages as typically bound on z/OS
   (DATETIME DEF -> ISO?).
7. Whether z/OS answers PRPSQLSTT for non-queries with SQLCARD only, and the SQLDXGRP
   contents it fills (base table and column names).
8. DRDA type used for ROWID and TIMESTAMP WITH TIME ZONE in QRYDSC.
9. Db2 13 BOOLEAN: no Db2 13 for z/OS page found showing a BOOLEAN column type.
   db2-node's BOOLEAN support (DRDA X'BE', SQLTYPE 2436) is LUW-sourced.

## 7. Sources

IBM Db2 for z/OS (IBM Docs):
- TCPALVER: https://www.ibm.com/docs/en/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_tcpalver.html
- TCP/IP connection processing (13): https://ibm.com/docs/en/SSEPEK_13.0.0/seca/src/tpc/db2z_tcpipconnectprocess.html
- Encrypted passwords from workstations: https://www.ibm.com/docs/en/SSEPEK_10.0.0/seca/src/tpc/db2z_sendencryptedpwfrompc.html
- Security mechanisms as requester: https://www.ibm.com/docs/SSEPEK_12.0.0/seca/src/tpc/db2z_securitymechanismasrequester.html
- JCC security: https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_cjvjcsec.html ; encryption: https://www.ibm.com/docs/SSEPEK_13.0.0/java/src/tpc/imjcc_cjvjcsen.html
- JCC stored procedures: https://www.ibm.com/support/knowledgecenter/SSEPEK_12.0.0/java/src/tpc/imjcc_jccenablespsandtables.html
- Product identifiers: https://www.ibm.com/docs/SSEPEK_12.0.0/java/src/tpc/imjcc_c0053013.html ; PRODUCTID_EXT: https://www.ibm.com/docs/en/SSEPEK_13.0.0/sqlref/src/tpc/db2z_bigv_productidext.html
- SQLCA fields: https://www.ibm.com/support/knowledgecenter/SSEPEK_12.0.0/sqlref/src/tpc/db2z_descriptionofsqlcafields.html
- -805: https://www.ibm.com/support/knowledgecenter/SSEPEK_10.0.0/codes/src/tpc/n805.html?view=kc
- 00D35E18: https://www.ibm.com/docs/SSEPEK_12.0.0/codes/src/tpc/00d35e18.html ; 00F30087: https://ibm.com/docs/SSEPEK_13.0.0/codes/src/tpc/00f30087.html
- DRDA exception reason codes: https://www.ibm.com/docs/SSEPEK_12.0.0/trbshoot/src/tpc/db2z_trbshootdrdaexceptconditionreasoncode.html
- Unicode CCSIDs: https://www.ibm.com/docs/SSEPEK_13.0.0/char/src/tpc/db2z_unicodeccsid.html ; subsystem CCSIDs: https://www.ibm.com/docs/en/SSEPEK_12.0.0/char/src/tpc/db2z_subsystemccsids.html ; EBCDIC CCSID field: https://www.ibm.com/docs/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_sccsid.html ; character conversion: https://ibm.com/docs/en/SSEPEK_13.0.0/inst/src/tpc/db2z_charconvconcepts.html
- Numeric types: https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_numbersintro.html ; SQLTYPEs: https://www.ibm.com/docs/SSEPEK_12.0.0/apsg/src/tpc/db2z_equivalentassemblerdatatypes.html
- Datetime: https://www.ibm.com/docs/en/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_date.html ; https://ibm.com/docs/en/SSEPEK_12.0.0/comref/src/tpc/db2z_bindoptdate.html ; https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_datetimerestrictions.html ; https://www.ibm.com/docs/en/SSEPEK_12.0.0/sqlref/src/tpc/db2z_datetimestringrepresentation.html
- Block fetch: https://www.ibm.com/support/knowledgecenter/SSEPEK_12.0.0/perf/src/tpc/db2z_ensureblockfetch.html ; fast implicit close: https://www.ibm.com/docs/SSEPEK_12.0.0/perf/src/tpc/db2z_fastimplicitclose.html ; EXTRASRV: https://www.ibm.com/docs/SSEPEK_12.0.0/inst/src/tpc/db2z_ipf_extrasrv.html
- Client info: https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_currentclientuserid.html ; https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_sp_wlmsetclientinfo.html
- GET_MESSAGE: https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_sp_getmessage.html
- CURRENT SCHEMA: https://www.ibm.com/docs/SSEPEK_12.0.0/sqlref/src/tpc/db2z_currentschema.html
- Location name: https://www.ibm.com/docs/SSEPEK_13.0.0/inst/src/tpc/db2z_ipf_db2locationname.html
- Function levels: https://www.ibm.com/docs/en/SSEPEK_13.0.0/wnew/src/tpc/db2z_db2functionlevels.html
- Catalog: https://www.ibm.com/support/knowledgecenter/en/SSEPEK_12.0.0/cattab/src/tpc/db2z_sysibmsysdummy1table.html ; https://www.ibm.com/support/knowledgecenter/en/SSEPEK_12.0.0/cattab/src/tpc/db2z_sysibmsystablestable.html

IBM books, APARs and notes:
- DB2 V8 Reference for Remote DRDA Requesters and Servers (SC18-7424-01): https://publibfp.dhe.ibm.com/epubs/pdf/dsnudj11.pdf
- DB2 9 Reference for Remote DRDA Requesters and Servers: https://publib.boulder.ibm.com/epubs/pdf/dsnudk10.pdf
- V8 Unicode white paper: https://public.dhe.ibm.com/software/data/db2/zos/presentations/migration/v8-unicode2-whitepaper-2004.pdf
- APAR PM09349 (QDB2 server class): https://www.ibm.com/support/pages/apar/PM09349
- APAR PM16903 (AES / -30082 reason 15): https://www.ibm.com/support/pages/apar/PM16903
- SQL0805N SYSLH21E example: https://www.ibm.com/support/pages/sql0805n-package-nullidsyslh21e-was-not-found
- SQLCAMESSAGE 00E7900C: https://www.ibm.com/support/pages/node/410555
- JCC 4.33 blog: https://community.ibm.com/community/user/blogs/paul-mcwilliams1/2023/11/16/ibm-data-server-driver-jdbc-v433-more-secure

IBM LUW client docs:
- securityMechanism: https://www.ibm.com/docs/en/SSEPGG_11.5.0/com.ibm.swg.im.dbclient.config.doc/doc/r_dsd-config_securitymechanism.html
- CLI bind files: https://www.ibm.com/support/knowledgecenter/SSEPGG_11.1.0/com.ibm.db2.luw.apdv.cli.doc/doc/r0007866.html
- BIND command: https://www.ibm.com/docs/SSEPGG_11.5.0/com.ibm.db2.luw.admin.cmd.doc/doc/r0001935.html
- SQLCA (LUW): https://www.ibm.com/support/knowledgecenter/SSEPGG_11.5.0/com.ibm.db2.luw.sql.ref.doc/doc/r0002212.html

IBM i:
- QCCSID / 65535: https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_74/ddp/rbal1apendixqccsid.htm
- Server CCSID support: https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_74/ddp/rbal1serversupport.htm
- DRDA and CDRA: https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_72/ddp/rbal1drdacdra.htm
- Generic bind options FAQ: https://www.ibm.com/support/knowledgecenter/ssw_ibm_i_73/ddp/rbal1faquserofdb2connspecify.htm
- Floating point: https://www.ibm.com/support/pages/node/642149

Open Group (partially readable):
- DRDA V4 Vol 1 (C066) TOC: https://pubs.opengroup.org/onlinepubs/9699939399/toc.pdf
- DDM (C814) TOC: https://pubs.opengroup.org/onlinepubs/9691989599/toc.pdf
- FD:OCA V2 (C912): https://pubs.opengroup.org/onlinepubs/009608799/c912.pdf.saved

Other:
- Oracle Database Provider for DRDA, datatypes: https://docs.oracle.com/en/database/oracle/oracle-database/19/drdas/datatype-support-and-conversion.html
- Apache Derby client Typdef / FloatingPoint: https://github.com/apache/derby (trunk, java/org.apache.derby.client)
- Wireshark DRDA dissector: https://github.com/wireshark/wireshark/blob/master/epan/dissectors/packet-drda.c
- Non-official: https://github.com/gurungabit/db2-node (crates/db2-napi CHANGELOG.md and README.md)
