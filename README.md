# DB2-IBM-zos-dev-emulator

A free and open DB2 emulator that aims to replicate the nuances of DB2 running
on mainframes (vs Linux).

It is a DRDA server, written in TypeScript with no native dependencies, that
answers on the wire the way Db2 for z/OS does: EBCDIC everywhere, big-endian
numbers, System/370 hexadecimal floating point, packages that must be bound,
Unicode catalog tables in an EBCDIC subsystem, and so on. Behind it sits a
small SQL engine (Node's built-in SQLite with a Db2 type layer), so clients can
create tables, insert, query and get Db2 SQLCODEs back.

It exists to test Db2 clients, first of all
[db2-node](https://github.com/rathboma/db2-node), without a mainframe. It is
not a database to keep data in.

## Use

Node 22.13 or later.

```sh
pnpm install
pnpm build
node dist/cli.js --port 50446          # or: --profile ibmi, --date-format USA, --sqlam 9, --verbose
```

Connect with location `DSNLOC1`, any user id and password:
`HOSTNAME=127.0.0.1;PORT=50446;DATABASE=DSNLOC1;UID=IBMUSER;PWD=SYS1`.

In tests, start it in-process:

```ts
import { startEmulator } from 'db2-zos-emulator'

const emulator = await startEmulator({ dateFormat: 'USA', sqlam: 9 })
const url = emulator.connectionString() // HOSTNAME=127.0.0.1;PORT=...;DATABASE=DSNLOC1;...
await emulator.close()
```

Options (`EmulatorOptions` in `src/config.ts`):

| Option                     | Default                                            | What it changes                                                               |
| -------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------- |
| `profile`                  | `zos`                                              | `ibmi` answers as Db2 for IBM i (`QAS`, `QSQ07050`, `QTDSQL400`, CCSID 65535) |
| `location`                 | `DSNLOC1`                                          | Location name clients must give in ACCRDB, else RDBNFNRM (SQL30061N)          |
| `productId`                | `DSN13015`                                         | PRDID and SRVRLSLV                                                            |
| `sqlam`                    | `10`                                               | Highest SQLAM level granted; below 10 the SQLDARD uses the DRDA 4 layout      |
| `unicodeManager`           | `false`                                            | Grant UNICODEMGR 1208, so DDM strings switch to UTF-8                         |
| `typdefnam`                | `QTDSQL370`                                        | `QTDSQL400`/`QTDSQLASC` send IEEE floats                                      |
| `ebcdic`                   | `{ sbcs: 37, mixed: 65534, graphic: 65534 }`       | Subsystem CCSIDs (MIXED DATA = NO gives 65534)                                |
| `omitNoCcsid`              | `false`                                            | Leave CCSIDMBC/CCSIDDBC out of ACCRDBRM when they are 65534                   |
| `dateFormat`, `timeFormat` | `ISO`                                              | `USA`, `EUR`, `JIS`: the DATE/TIME install options                            |
| `securityMechanisms`       | `[3]`                                              | Accepted SECMECs; others get ACCSECRD with this list                          |
| `users`                    | any                                                | `{ USER: 'password' }`; wrong ones get SECCHKRM (SQL30082N)                   |
| `packages`                 | NULLID SYSSH\*, SYSSN\*, SYSLH\*, SYSLN\*, SYSSTAT | Bound packages; others give SQLCODE -805                                      |
| `currentData`              | `false`                                            | CURRENTDATA(YES): ambiguous cursors use fixed row protocol                    |
| `keepDynamic`              | `false`                                            | KEEPDYNAMIC(YES): prepared statements survive COMMIT                          |

## What it reproduces

The research behind each item is in [research/](research/), with sources:
`official-docs.md` (IBM and Open Group documentation), `jdbc-jcc.md` and
`odbc-cli.md` (black-box runs of IBM's JDBC and CLI drivers against a fake
server, with traces in `research/traces/`).

- **Handshake**: EXCSATRD with server class `QDB2` and `DSNvvrrm` release
  level, all DDM strings in EBCDIC CCSID 500, UNICODEMGR refused. ACCSEC
  offers USRIDPWD; SECCHK checks users; ACCRDBRM carries PRDID, TYPDEFNAM
  `QTDSQL370`, TYPDEFOVR with the subsystem CCSIDs and CRRTKN, and no
  PKGDFTCST, RDBINTTKN or USRID (so there is no interrupt token for cancel),
  and no connect SQLCARD.
- **Data**: big-endian integers, REAL/DOUBLE as System/370 hexadecimal
  floats, packed decimals, EBCDIC text, DATE/TIME in the configured format,
  TIMESTAMP with 0-12 fraction digits, BINARY/VARBINARY, FOR BIT DATA, ROWID.
- **Encoding schemes**: tables are EBCDIC unless created `CCSID UNICODE`.
  Unicode columns (and the catalog tables `SYSIBM.SYSTABLES` and
  `SYSCOLUMNS`) use CCSIDs 367/1208/1200 and are marked in QRYDSC with
  MDD/SDA late descriptors, as the session's CCSIDs are EBCDIC.
  `SYSIBM.SYSDUMMY1` is EBCDIC, as on z/OS.
- **SQLCA**: SQLERRP starts with `DSN`, tokens are EBCDIC in the single-byte
  slot joined by X'FF' and cut to 70 bytes. No message text (z/OS sends none).
- **Packages**: statements run in package sections; an unbound package gives
  SQLCODE -805 (SQLSTATE 51002). Collections other than NULLID can be bound
  to test CURRENTPACKAGESET.
- **Queries**: limited block protocol with rows split across blocks,
  MAXBLKEXT (capped at 100), fast implicit close with ENDQRYRM + SQLCARD
  +100; fixed row protocol for `FOR UPDATE` cursors; OPNQFLRM + SQLCARD when a
  cursor cannot open (what IBM's JDBC driver requires after a failed PREPARE).
- **Units of work**: RDBUPDRM on the first change, ENDUOWRM on commit and
  rollback, SQLCODE -911 when a second connection writes while another holds
  the database.
- **Special registers**: `SET CLIENT USERID|WRKSTNNAME|APPLNAME|ACCTNG` in
  EXCSQLSET (what IBM drivers send to z/OS), `SYSPROC.WLM_SET_CLIENT_INFO`,
  `SET CURRENT SQLID|SCHEMA|PACKAGESET`, and `CURRENT ...` in queries.

### IBM's own drivers

IBM's JDBC and CLI drivers check for a Db2 Connect licence when they connect
to Db2 for z/OS or IBM i: right after ACCRDB they call a procedure in package
`DB2LIC.SYSLIC`, which `db2connectactivate` creates on licensed subsystems.
The emulator answers that call as an unactivated subsystem does (SQLCODE
-805), so IBM drivers fail with SQL1598N / -4230 unless the user has a
client-side Db2 Connect licence. The emulator does not and will not fake an
activation. Non-IBM clients such as db2-node do no licence check.

## What it does not do (yet)

- Not verified against a real z/OS. The guesses are marked in the code and in
  `research/`: the SQLAM level Db2 12/13 grants and its SQLDARD layout, the
  MDD/SDA bytes for Unicode columns, whether ACCRDBRM sends 65534 for missing
  CCSIDs, and the exact EXCSATRD strings.
- Security: only USRIDPWD and user-id-only. No EUSRIDPWD (DES or AES), no
  TLS, no PassTickets or Kerberos.
- Types: no LOBs (CLOB/BLOB/DBCLOB, locators, progressive streaming), XML,
  DECFLOAT, TIMESTAMP WITH TIME ZONE, BOOLEAN; no mixed or double-byte EBCDIC
  (930/939/1390 ...): EBCDIC tables are single-byte, as with MIXED DATA = NO.
- SQL: what SQLite runs after the rewrite (table names, `FETCH FIRST`,
  `FOR READ ONLY`, `WITH UR`, special registers). No stored procedures but
  `WLM_SET_CLIENT_INFO`, no `SYSIBM.SQLTABLES`-style catalog procedures, no
  scrollable cursors or rowsets, no multi-row FETCH, no two-phase commit.
- A single shared database with one writer at a time; DDL is not undone by
  rollback beyond what SQLite undoes.

## Plan

1. Done: wire layer, handshake, SQL engine, packages, cursors, the z/OS data
   formats above, and the db2-node integration suite that runs against it.
2. Next: LOB columns with EXTDTA, DECFLOAT and TIMESTAMP WITH TIME ZONE;
   EUSRIDPWD with DES and AES (TCPALVER=SERVER_ENCRYPT); mixed EBCDIC
   (SO/SI) for MIXED DATA = YES subsystems.
3. Later: the `SYSIBM.SQLTABLES`/`SQLCOLUMNS` procedures and
   `SYSIBM.SQLCAMESSAGE`, scrollable cursors and rowsets, and recording
   captures from a real z/OS (IBM Z Development and Test Environment or Wazi)
   to replace the guesses.

## Layout

| Folder        | What is in it                                                 |
| ------------- | ------------------------------------------------------------- |
| `src/wire`    | DSS framing, DDM objects, code points                         |
| `src/codec`   | EBCDIC and Unicode CCSIDs, HFP, packed decimal, date formats  |
| `src/engine`  | SQL engine: lexer, Db2-to-SQLite rewrite, DDL, catalog, types |
| `src/reply`   | Reply builders: SQLCA, SQLDARD, QRYDSC/QRYDTA, reply messages |
| `src/session` | One connection: handshake, packages, statements, cursors      |
| `research`    | Notes from IBM docs and IBM drivers, traces, probe tools      |

Files stay under 300 lines where possible and never over 500 (ESLint).

## Development

```sh
pnpm test        # unit and wire tests
pnpm lint
pnpm typecheck
```

## Licence

Apache 2.0.
