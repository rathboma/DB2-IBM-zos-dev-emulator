# Db2 for z/OS Dev Emulator

A free, open source Db2 server that talks like Db2 on a mainframe.

Db2 for z/OS (and Db2 for IBM i) speaks the same DRDA protocol as Db2 on
Linux, but the details are different: everything is EBCDIC, floats use an old
IBM format, packages have to be bound, and errors look different. If you're
building a Db2 client, you need a mainframe to test those things. Most of us
don't have one.

This emulator answers on the wire the way z/OS does, so you can test your
client on your laptop or in CI. It's written in TypeScript, has no native
dependencies, and stores data in Node's built-in SQLite.

We built it to test [db2-node](https://github.com/rathboma/db2-node), a pure
TypeScript Db2 driver we're making for [Beekeeper Studio](https://www.beekeeperstudio.io).

## Who it's for

- People building Db2 drivers, ORMs or SQL tools
- CI pipelines that need a z/OS-like Db2 that starts in milliseconds
- Anyone curious about how Db2 for z/OS behaves on the wire

It's not a real database. SQL runs on SQLite after a light rewrite, so don't
expect Db2's SQL behaviour, and don't keep data in it.

## Quick start

### Docker

```sh
docker run --rm -p 50446:50446 rathboma/db2-zos-emulator
```

Connect to `127.0.0.1:50446`, database `DSNLOC1`, with any username and
password:

```text
HOSTNAME=127.0.0.1;PORT=50446;DATABASE=DSNLOC1;UID=IBMUSER;PWD=SYS1
```

Change settings with flags or environment variables:

```sh
docker run --rm -p 50446:50446 rathboma/db2-zos-emulator --profile ibmi --date-format USA
docker run --rm -p 50446:50446 -e DB2EMU_USERS=IBMUSER:SYS1 rathboma/db2-zos-emulator
```

Images are built for amd64 and arm64. `latest` follows `main`, version tags
(like `0.1.0`) follow releases. Data is in memory and goes away when the
container stops.

### From source

You need Node 22.13 or later.

```sh
pnpm install
pnpm build
node dist/cli.js          # listens on 127.0.0.1:50446
node dist/cli.js --help   # all the options
```

### In your tests

It isn't on npm yet, so install it from GitHub, pinned to a commit:

```sh
pnpm add -D github:rathboma/DB2-IBM-zos-dev-emulator#<commit>
```

```ts
import { startEmulator } from 'db2-zos-emulator'

const emulator = await startEmulator({ dateFormat: 'USA' })
emulator.connectionString() // HOSTNAME=127.0.0.1;PORT=...;DATABASE=DSNLOC1;...
await emulator.close()
```

Each emulator picks a free port and gets its own database, so tests can run
several with different settings.

## Options

Every option works as a flag or as a `DB2EMU_*` environment variable. Flags
win. Booleans take `1`, `true`, `yes` or `on`, and `--no-verbose` (and so on)
turns one off.

| Flag                | Variable                 | Default         | What it does                                                    |
| ------------------- | ------------------------ | --------------- | --------------------------------------------------------------- |
| `--host`            | `DB2EMU_HOST`            | `127.0.0.1`     | Interface to listen on (`0.0.0.0` in Docker)                    |
| `--port`            | `DB2EMU_PORT`            | `50446`         | TCP port                                                        |
| `--profile`         | `DB2EMU_PROFILE`         | `zos`           | `ibmi` behaves like Db2 for IBM i                               |
| `--location`        | `DB2EMU_LOCATION`        | `DSNLOC1`       | Database (location) name. `EMULATOR` for `ibmi`                 |
| `--product-id`      | `DB2EMU_PRODUCT_ID`      | `DSN13015`      | Server version, e.g. `DSN12015` for Db2 12                      |
| `--sqlam`           | `DB2EMU_SQLAM`           | `10`            | Highest SQLAM level (7-10)                                      |
| `--date-format`     | `DB2EMU_DATE_FORMAT`     | `ISO`           | `USA`, `EUR` or `JIS`                                           |
| `--time-format`     | `DB2EMU_TIME_FORMAT`     | `ISO`           | `USA`, `EUR` or `JIS`                                           |
| `--users`           | `DB2EMU_USERS`           | anyone          | `USER:password,OTHER:secret`. Others are refused                |
| `--packages`        | `DB2EMU_PACKAGES`        | NULLID packages | Bound packages (`COLL.PKG`, `*` allowed). Others fail with -805 |
| `--unicode-manager` | `DB2EMU_UNICODE_MANAGER` | off             | Switch protocol strings to UTF-8                                |
| `--current-data`    | `DB2EMU_CURRENT_DATA`    | off             | CURRENTDATA(YES)                                                |
| `--keep-dynamic`    | `DB2EMU_KEEP_DYNAMIC`    | off             | KEEPDYNAMIC(YES): prepared statements survive COMMIT            |
| `--verbose`         | `DB2EMU_VERBOSE`         | off             | Log every request and reply                                     |

`startEmulator()` takes the same settings and a few more (CCSIDs, TYPDEFNAM,
security mechanisms). See `EmulatorOptions` in [src/config.ts](src/config.ts).

## What it emulates

- EBCDIC everywhere: protocol strings, SQL text, error tokens and table data
- Big-endian numbers and System/370 hex floats for REAL and DOUBLE
- Unicode tables (and the Unicode catalog) inside an EBCDIC subsystem
- z/OS style errors (SQLERRP `DSN...`, no message text)
- Packages: an unbound package gives SQLCODE -805
- SQLAM levels 7 to 10, with the older SQLDARD layout below 10
- USA, EUR and JIS date and time formats
- Block fetches, fixed row protocol for `FOR UPDATE` cursors
- Commit and rollback, -911 when two connections write at once
- Prepared statements dropped at commit (KEEPDYNAMIC NO)
- `SET CLIENT ...`, `SET CURRENT SQLID|SCHEMA|PACKAGESET` and `CURRENT ...` registers
- An IBM i profile

## What it doesn't do (yet)

- It hasn't been checked against a real z/OS. A few details are guesses, and
  they're marked in the code and in [research/](research/). SQLAM 7-9 and
  the Unicode column descriptors follow Apache Derby.
- Logins are plain user ID and password only. No encrypted passwords, TLS or
  Kerberos.
- No LOBs, XML, DECFLOAT, BOOLEAN or timestamps with time zone
- No double-byte or mixed EBCDIC (Japanese, Chinese, Korean code pages)
- No stored procedures (apart from `WLM_SET_CLIENT_INFO`), scrollable cursors
  or multi-row fetch
- One shared in-memory database, one writer at a time

### IBM's own drivers won't connect

IBM's JDBC and CLI drivers check for a Db2 Connect licence when they connect
to z/OS or IBM i. The emulator answers like a server without one, so those
drivers stop with SQL1598N unless you have a client licence. We won't fake
the licence. Drivers that don't do this check, like db2-node, work fine.

## How db2-node uses it

db2-node installs the emulator as a dev dependency, pinned to a commit. Its
`pnpm test:emulator` suite starts emulators in-process and runs the driver
against them on every pull request. When the emulator changes, bump the
commit in db2-node's `package.json`.

## Research notes

The [research/](research/) folder explains where each behaviour comes from:

- `official-docs.md`: IBM documentation and the Open Group DRDA specs
- `jdbc-jcc.md`, `odbc-cli.md`: what IBM's JDBC and CLI drivers send and
  expect, from running them against a fake server (no decompiling)
- `traces/`: the raw traces, and `tools/`: the scripts that made them

## Development

```sh
pnpm test
pnpm lint
pnpm typecheck
docker build -t db2-zos-emulator .
```

Source files stay under 300 lines where possible, and never over 500.

### Publishing the Docker image

GitHub Actions builds the image on every pull request. On `main` and on `v*`
tags it pushes to Docker Hub. It needs two repository secrets:
`DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (a Docker Hub access token with
read and write access). Until they're set, it builds without pushing. Set the
`DOCKERHUB_IMAGE` variable to publish under a different name.

To release, push a tag like `v0.2.0`.

## License

Apache 2.0.
