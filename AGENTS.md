# Virga development guide

Virga is the super-agent (the Desk) on a tnega server. tnega is in `tnega/`
(git submodule, pinned); its rules (`tnega/AGENTS.md`) apply here too: every
capability is a plugin on its own Fiber, capability seams keep Service
Definition, Provider and Consumer in separate packages, no `any` or type
assertions to get past an error, tests next to the code they cover.

## Boundary with tnega

- Virga uses tnega only through generic hooks: `ServerExtension` /
  `ServerExtensionHost` (`@tnega/host`), `runServerCommand(..., { extensions })`
  (`@tnega/cli/server-command`), Project `extensions`, the open Project `kind`
  and the Box message kind `signal`.
- Never edit files under `tnega/` from this repository. When Virga needs a
  new hook, add a generic one in tnega (a PR there), then pin the new commit
  here. tnega must never import `@virga/*` or know about the Desk.
- Terms: `CONTEXT.md` (Desk, Source, Signal, Topic, Gate, Work, Mandate…).
  Plan and phases: `docs/plans/super-agent-backend.md`, ADR 0019.

## Layout

- `packages/desk` (`ctx.desk` Definition), `desk-engine` (Provider),
  `desk-store` / `desk-store-pg`, `policy`, `sources` (`ctx.sources`),
  `source-github` / `source-slack` / `source-feishu`, `desk-threads`,
  `tool-desk-route` / `tool-work`, `desk-routes`: see `packages/README.md`.
- `packages/server`: composition (`deskCapability`), the `virga()` server
  extension, the Desk screen route and the `virga` command.
- `packages/client`: the Desk API shapes and `createDeskClient`.
- `apps/web`: the Desk screen, conversation first: the Desk's conversation as home, a panel
  beside it for Work and How I work. Its rules are `docs/design/desk.md` (tnega's Paper look
  under Virga's own `--d-*` tokens in `styles/tokens.css`); colours only from those tokens, light
  and dark together, `desk-contrast.test.ts` keeps contrast. Preview without a server:
  `pnpm --filter @virga/web preview:fixtures`.

## Checks

`pnpm typecheck`, `pnpm lint`, `pnpm test`. Conventional Commits, subjects
under 72 characters. Feature PRs do not edit a CHANGELOG.
