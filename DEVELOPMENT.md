# Development

How the emulator is built, tested and published. For using it, see
[README.md](README.md).

## Setup

You need Node 22.13 or later and pnpm.

```sh
pnpm install
pnpm test        # unit, wire and command-line tests
pnpm lint
pnpm typecheck
pnpm build       # dist/index.js (library) and dist/cli.js (server)
docker build -t db2-zos-emulator .
```

## Where things are

| Folder        | What's in it                                                  |
| ------------- | ------------------------------------------------------------- |
| `src/wire`    | DSS framing, DDM objects, code points                         |
| `src/codec`   | EBCDIC and Unicode CCSIDs, hex floats, packed decimal, dates  |
| `src/engine`  | SQL engine: lexer, Db2-to-SQLite rewrite, DDL, catalog, types |
| `src/reply`   | Reply builders: SQLCA, SQLDARD, QRYDSC/QRYDTA, reply messages |
| `src/session` | One connection: handshake, packages, statements, cursors      |
| `src/cli*.ts` | The command line and its `DB2EMU_*` variables                 |
| `research`    | Notes from IBM docs and IBM drivers, traces, probe tools      |

Files stay under 300 lines where possible, and never over 500 (ESLint checks).

## Research notes

[research/](research/) explains where each behaviour comes from:

- `official-docs.md`: IBM documentation and the Open Group DRDA specs
- `jdbc-jcc.md`, `odbc-cli.md`: what IBM's JDBC and CLI drivers send and
  expect, from running them against a fake server (no decompiling)
- `traces/`: the raw traces, and `tools/`: the scripts that made them

Anything that's a guess rather than observed is marked as one, there and in
the code.

## better-db2

[better-db2](https://github.com/rathboma/db2-node) installs the emulator as a
dev dependency, pinned to a commit. Its `pnpm test:emulator` suite starts
emulators in-process and runs the driver against them in CI. When the
emulator changes, bump that commit in better-db2's `package.json`.

## Publishing the Docker image

`.github/workflows/docker.yml` builds the image and smoke-tests it on every
pull request. On `main` and on `v*` tags it builds amd64 and arm64 images and
pushes them to Docker Hub as `rathboma/db2-zos-emulator`.

It needs two repository secrets: `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`
(a Docker Hub access token with read and write access). Until they're set, it
builds without pushing. Set the repository variable `DOCKERHUB_IMAGE` to
publish under another name.

Tags: `latest` follows `main`, `v0.2.0` gives `0.2.0` and `0.2`, and every
push gets `sha-abc1234`. To release, bump `package.json` and push a `v` tag.

## Roadmap

1. Next: LOBs, DECFLOAT and timestamps with time zone; encrypted passwords
   (DES and AES); mixed EBCDIC for MIXED DATA = YES subsystems.
2. Later: catalog procedures like `SYSIBM.SQLTABLES`, scrollable cursors and
   rowsets, and captures from a real z/OS to replace the guesses.
