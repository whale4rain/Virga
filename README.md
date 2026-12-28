# Virga

Virga is the super-agent that runs on a [tnega](https://github.com/whale4rain/tnega)
server: one **Desk** per signed-in person that hears GitHub, Slack and Feishu,
decides what is really asked of them, and turns it into work in their tnega
projects, then follows that work to the end (pull requests, CI, replies).

## How it relates to tnega

Virga is not a fork. tnega sits in `tnega/` as a git submodule pinned to an
exact commit, and its packages are part of this pnpm workspace, so Virga and
tnega share one copy of every module. Virga mounts on tnega through generic
hooks only:

- a **server extension** (`ServerExtension` in `@tnega/host`), which gets the
  database, the Project host of a folder, the signed-in person, folder secrets
  and server settings;
- **Project extensions**, which give the Desk's coordinator and Work threads
  their tools;
- an open Project **kind** (`desk`) and the Box message kind **`signal`**.

tnega has no Desk-specific code. `virga server start` is tnega's own
`server start` with the Desk added.

## Get started

```sh
git clone --recursive https://github.com/whale4rain/Virga
cd Virga
pnpm install
pnpm build                  # tnega's app and the Desk screen
pnpm virga server init ...  # same as tnega server init
pnpm virga server start     # tnega's server plus the Desk; open <server>/virga/
```

Running it, Sources and the Policy: [docs/guide.md](docs/guide.md). Design:
[docs/plans/super-agent-backend.md](docs/plans/super-agent-backend.md) and
[ADR 0019](docs/adr/0019-super-agent-desk.md). Packages:
[packages/README.md](packages/README.md).

## Layout

| Path | What |
|---|---|
| `packages/` | The Desk's packages (`@virga/*`): domain, store, engine, Sources, tools, routes, server composition, client |
| `apps/web/` | The Desk screen (React), served at `/virga/` on the tnega server's origin |
| `tnega/` | tnega, pinned (git submodule) |
| `docs/` | Guide, plan, ADR |

## Updating tnega

```sh
git -C tnega fetch origin main && git -C tnega checkout <commit>
pnpm install && pnpm typecheck && pnpm test
git add tnega && git commit -m "chore: pin tnega <short sha>"
```

## Checks

`pnpm typecheck`, `pnpm lint`, `pnpm test` (the Desk end to end on PGlite with
a mock GitHub).
