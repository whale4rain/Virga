# Virga packages

The super-agent's backend (`../docs/plans/super-agent-backend.md`, ADR 0019):
one Desk per account on a server, a Project of kind `desk` whose work can
also come from outside Sources. Built so far: SA0 (foundations), SA1
(hear GitHub, explicit requests only), SA2 (follow a Work's pull request
and CI), SA4 (Gate, Policy, Forecast) and, behind `VIRGA_SOURCES`, SA5's
Slack and Feishu kinds. Mounted by `@virga/server` (`virga()`, a tnega server extension) when the
server has sign-in, Postgres and the control loop; `virga server start` runs it.

| Package | Role |
|---|---|
| `desk` (`@virga/desk`) | Service Definition of `ctx.desk`: the domain types, stage table, effect kinds |
| `policy` (`@virga/policy`) | Pure library: the Gate, Policy hash and validation |
| `desk-store` (`@virga/desk-store`) | Service Definition of `ctx.deskStore`: one transaction per command under the Desk's lock |
| `desk-store-pg` (`@virga/desk-store-pg`) | Postgres Provider of `ctx.deskStore` (PGlite in tests) |
| `sources` (`@virga/sources`) | `ctx.sources`: the registry of Source kinds |
| `source-github` (`@virga/source-github`) | The GitHub kind: signed webhooks in (comments, reviews, opened / closed / merged, failed checks), or polling the REST API (`connection: 'poll'`); issue comments out |
| `source-slack` (`@virga/source-slack`) | The Slack kind: Events API webhooks signed with the app's signing secret, or Socket Mode, in; thread replies out |
| `source-feishu` (`@virga/source-feishu`) | The Feishu / Lark kind: encrypted, signed event callbacks, or the long connection, in; thread replies out |
| `source-mail` (`@virga/source-mail`) | The mail kind: an IMAP mailbox in (senders checked by DMARC/DKIM), replies saved as drafts |
| `source-calendar` (`@virga/source-calendar`) | The calendar kind: a CalDAV calendar read every 5 minutes; never writes |
| `source-listeners` (`@virga/source-listeners`) | Runs each listening Source's connection once in the cluster, under the lease `source:<id>` |
| `desk-engine` (`@virga/desk-engine`) | Provider of `ctx.desk`: intake, Gate, assessments, accept, Works, the ordered reply outbox |
| `desk-threads` (`@virga/desk-threads`) | Executor adapter: candidates to the coordinator, Works to threads, Inputs to running threads |
| `tool-desk-route` (`@virga/tool-desk-route`) | Coordinator tools `desk_read`, `work_route`, `work_note` (a project extension) |
| `tool-work` (`@virga/tool-work`) | Work thread tools `work_ack`, `work_report`, `topic_follow`, `topic_unrelated`, `signal_hand_back` (a project extension) |
| `desk-routes` (`@virga/desk-routes`) | `POST /hooks/<hookId>`; `GET /api/desk`; Sources (`GET`/`POST /api/desk/sources`, `PUT /api/desk/sources/<id>`); `PUT /api/desk/policy`, `POST /api/desk/policy/replay`; Works (`GET /api/desk/works`, `GET /api/desk/works/<id>`, `POST …/<id>/messages`, `/stop`, `/retry`); `POST /api/desk/signals/<id>/reassess`; Relays (`GET /api/desk/relays`, `POST …/<id>`); Contacts (`GET`/`POST /api/desk/contacts`, `PUT`/`DELETE …/<id>`); memory (`GET`/`POST /api/desk/memory`, `DELETE …/<id>`); members (`POST /api/desk/members`, `DELETE …/<accountId>`; header `x-virga-desk` opens a shared Desk); Forecast (`GET /api/desk/forecast`, `POST /api/desk/forecast/<id>/review`); `GET /api/desk/stream`, Server-Sent Events with `{ revision, areas? }` on every write |
| `desk-push` (`@virga/desk-push`) | Web Push to people's devices: `GET /api/desk/push` (the VAPID public key), `GET`/`POST /api/desk/push/subscriptions`, `DELETE …/<id>`; the `desk.push` effect sends a Work's need to each device and forgets the ones gone (404/410) |
| `desk-digest` (`@virga/desk-digest`) | The owner's daily mail: `GET`/`PUT /api/desk/digest` (`{ email, hour }`, UTC), an hourly schedule that sends each Desk's once a day, `smtpSender` over nodemailer |
| `server` (`@virga/server`) | Composition: `deskCapability`, the `virga()` tnega server extension, the Desk screen at `/virga/` and the `virga` command |
| `client` (`@virga/client`) | The Desk API's JSON shapes, the Dock grouping and `createDeskClient` for `/api/desk*` |
| `desk-eval` (`@virga/desk-eval`) | Not shipped: runs the Desk's agent on scenarios against a real model and reports what it decided and posted (`pnpm desk-eval`) |

## How a mention becomes a reply

1. GitHub posts a signed webhook to the Source's own `/hooks/<hookId>`. The
   Source checks the signature with its own secret and makes Signals; the
   engine stores each once (by its GitHub id), and hands a person's message
   on a Topic some Work follows straight to that Work.
   A finished Work resumes only for a person the Policy allows there.
2. Otherwise the Gate decides: an allowed person who mentions the account is
   an explicit request; a listed bot, or a message the Source's admission
   table lets in, is an inferred one. The coordinator may accept an inferred
   request only under a written rule it judges to apply, and outside `act`
   mode that accept is recorded as a forecast (`GET /api/desk/forecast`,
   reviewed right or wrong). Everything else is filtered. Saving the Policy
   gates waiting Signals again and tells each open Work, once, when a rule it
   relies on or its asker changed.
3. A pass groups a Topic's queued Signals into one Assessment and stores a
   `desk.candidate` effect; the adapter puts it in front of the coordinator
   as a `signal` envelope from `desk` (never from the user).
4. The coordinator answers with `work_route`. Accept is one transaction: the
   Work, its Mandate, its Follow, its first Assignment and the optional
   acknowledgement. The adapter spawns the Work's thread with the Mandate as
   its brief.
5. The thread uses `work_ack` and `work_report`; replies leave through the
   outbox, in order per Work and Topic, as GitHub comments.
6. A thread that opens a pull request names it (`work_report`'s `pr`, or
   `topic_follow` with `opened`). The Work follows it: reviews, comments and
   failed check runs on it reach the thread with no coordinator turn. When
   all of the Work's own pull requests are closed it ends `merged` (if one
   merged) or `closed`, and its thread is stopped; a Work that opened none
   ends `closed` when the issue it was asked on closes. A person the Policy
   allows can still resume it by writing there.
7. A message that reached a Work but asks for more than its Mandate is handed
   back (`signal_hand_back`) and goes to the Gate, once, marked with why.

Every command writes the outside actions it causes in the same transaction
(`desk_effect`); the relay hands them to `ctx.effects` after commit. Every
handler checks the stored facts before acting, so a repeated effect does
nothing new.

The app reads all of this through `@tnega/client` (`api.desk*`, and
`deskDock` for the dock's groups).

## Not yet (SA5 and later)

Following a pull request a thread
opened without saying so (by its branch), the Desk view in the app (the client API is ready). A Desk's coordinator can have at most
`maxChildren` threads at once, as any project.
