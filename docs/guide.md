# Running the Desk (preview)

The Desk hears GitHub for each signed-in person and turns what is asked of
them into work in their projects (see `plans/super-agent-backend.md`).
It runs on a tnega server (see `tnega/docs/guide/server.md` for setting one
up: Postgres, `server.env`, members). Start that server with Virga's command
instead of `tnega server start`; every `tnega server` command and setting works
the same:

```sh
git clone --recursive https://github.com/whale4rain/Virga && cd Virga
pnpm install && pnpm build          # the Desk screen, served at /virga/
pnpm virga server start             # was: tnega server start with TNEGA_DESK=on
```

`pnpm build` builds tnega's own app (sign-in, the owner's invite link,
sessions at `/`) and the Desk screen (`/virga/`). A model key alone is
enough: with only `DEEPSEEK_API_KEY` set, turns go to DeepSeek's API. Behind
an HTTPS proxy, Node's `fetch` uses it only with `NODE_USE_ENV_PROXY=1`.

`VIRGA=off` in `server.env` (or the environment) leaves the Desk out. The
old `TNEGA_DESK=off` still counts. A systemd unit that ran
`tnega server start` now runs `pnpm --dir <Virga> virga server start`.
`virga server deploy` is not offered yet: tnega's Docker image runs tnega
alone, without the Desk.

A server GitHub cannot reach (no public URL, a laptop) can poll instead:
add the Source with `"connection": "poll"` in its config and save the Desk's
`GITHUB_TOKEN`. Every 30 s it reads new comments, review comments, and issues
and pull requests opened or closed (conditional requests, so a quiet
repository costs no rate limit), and waits out GitHub's rate limits. After a
restart it reads back the last 24 hours. Reviews without a comment, check
runs and comment edits still need the webhook (edits are not heard either way).

`VIRGA_GITHUB_API` points the GitHub Source at GitHub Enterprise
(`https://ghe.example.com/api/v3`; plain http only on localhost, for a mock).

Mail and calendar Sources refuse a host on the server's own network
(loopback, private ranges, link-local such as 169.254.169.254, `.local`),
so a Desk cannot point the server at its own services. If your mail or
calendar server is on your own network, set `VIRGA_ALLOW_PRIVATE_HOSTS=1`.

The keys Sources write with (`GITHUB_TOKEN`, `SLACK_BOT_TOKEN`, …) live in the
owner's folder secrets. The owner can type them on the Desk screen:
`GET /api/desk/keys` lists the keys this server's Sources use and whether each
is saved (never a value), `PUT /api/desk/keys/<NAME>` with `{"value": "…"}`
keeps one, `DELETE` forgets it.

Each person then has a Desk at `/virga/` (the Desk screen) and `GET /api/desk`. `POST /api/desk/sources` with
`{"kind": "github", "config": {"repo": "owner/name", "account": "<bot login>"}}`
answers with the webhook path and its secret, shown once: point a GitHub
webhook at `<public url><hookPath>` with that secret, sending issue comments,
issues, pull requests, pull request reviews and review comments, check runs and
check suites. `PUT /api/desk/policy`
with `{"policy": {...}, "expectedVersion": n}` sets who may start work;
`expectedVersion` is the version `GET /api/desk` showed, and a stale one is
refused with 409.

A Policy has an accept mode (`off`, `observe`, `act`), written rules, and per
Source an allowed list, a bot list and an optional admission table. A mention
from an allowed person is an explicit request. A mention from a listed bot,
or a message an admission row lets in (for example
`{"from": "anyone", "event": "opened", "topic": "issue/"}` for every new
issue) (a `topic` ending in `/` matches a family of Topics; otherwise it
matches that Topic and those under it, so `check/main` never takes
`check/main-experimental`), is only an inferred request: the coordinator may accept it only under
a written rule it judges to apply, and outside `act` mode that accept is
recorded as a forecast instead of starting work. `GET /api/desk/forecast`
lists the last week's forecasts with a count per rule, and
`POST /api/desk/forecast/<id>/review` with `{"right": true}` marks one right
or wrong. Saving a Policy tells each open Work, once, when a rule it relies on
or the person who asked for it changed.

### Acting by itself, slots and budgets

In `act` mode only rules marked `"act": true` start work by themselves; the
others stay forecasts. A rule can be marked only once at least 3 of its
forecasts from the last 30 days were reviewed and at least 80% of those were
right; otherwise saving answers 400 and says which rule is not ready. Each
Work a rule starts by itself is announced once in the Desk's conversation.

A Policy's optional `limits` sets how much runs at once:
`{"slots": 4, "dailyWorks": 10, "budget": {"tokens": 400000, "minutes": 60}}`
(the defaults). Past `slots`, an accepted Work waits for a slot; work a person
asked for may use one more. Past `dailyWorks` Works started by rules in 24
hours, a rule's accept is recorded as a forecast with that reason. Each new
Mandate gets the budget; every minute the server reads what the Work's thread
used since its run started (tokens and minutes of running turns), and past
the budget the thread stops and the Work asks whether to run it again with a
fresh budget.

`POST /api/desk/policy/replay` with `{"policy": …, "since"?: ms}` runs a draft
Policy's Gate over the recorded messages (default: the last week) next to the
saved one's and lists what would change, and which rules are not ready to
act. Nothing is saved. The Rules page offers it as "Check against recent
messages".

### Slack and Feishu (preview)

GitHub is always there. Slack and Feishu are off until the server lists them
in `VIRGA_SOURCES` (`slack`, `feishu`, or `lark` for Lark's international
API), then a restart:

```sh
VIRGA_SOURCES=slack,feishu   # the old TNEGA_DESK_SOURCES is still read
```

The Desk's Sources screen then offers them. On webhooks the server needs a
public URL (`TNEGA_PUBLIC_URL`); a server without one can hold a connection
instead (Slack's Socket Mode, Feishu's long connection, chosen when the Source
is added). Each connected Source is held once in the cluster, under the lease
`source:<id>`, and opened again when it drops; a Source that cannot connect is
logged as `[virga] <kind> Source <name>: <why>` and tried again, waiting longer each time up to a minute.

- **Slack.** Make a Slack app with a bot user. Add the Source with the
  workspace id (`T…`), the bot's user id (`U…`) and the app's signing secret.
  Set the Source's hook URL as the Request URL under Event Subscriptions and
  subscribe the bot to `app_mention`, `message.channels`, `message.groups` and
  `message.im`. Save the bot token (`xoxb-…`) as `SLACK_BOT_TOKEN` in the
  person's folder secrets; replies go into the thread the request came from.
  On Socket Mode no signing secret or hook URL is needed: turn Socket Mode on in
  the app, subscribe the same events, and save an app-level token (`xapp-…`,
  scope `connections:write`) as `SLACK_APP_TOKEN`.
- **Feishu / Lark.** Make a custom app with a bot and set an Encrypt Key (events
  without one are refused). Add the Source with the app id (`cli_…`), the bot's
  open id (`ou_…`), the Verification Token and the Encrypt Key. Set the hook URL
  as the Request URL under Events and callbacks and add `im.message.receive_v1`.
  Save the App Secret as `FEISHU_APP_SECRET` in the person's folder secrets.
  On the long connection ("Receive events through persistent connection") no
  Encrypt Key, Verification Token or hook URL is needed; the App Secret opens it.

A mention or direct message from someone who may not ask is not dropped
silently: it shows on Today under "Messages for you", where you can have
tnega do it and reply (it becomes your own request), reply yourself without
any work, or ignore it. On the People page you can give people one name
across Sources (it suggests accounts with the same name); a name only changes
how messages are shown, never who may ask.

The Desk keeps short notes, for months, about each person (by their Contact
when you linked one) and each written rule: how each Work they asked for or a
rule started ended, how each reviewed forecast went, and what the coordinator
chose to keep about a person (`desk_remember`). A rule's notes hold only the
date, title and outcome and your reviews, so outside text cannot widen what the
rule covers. The coordinator sees the newest ones with each request, marked as
context, never permission. A person's notes include those kept on each account
before you linked it. You see them on the People page (notes on accounts not
linked to anyone are listed at the bottom), can add your own and forget any
(`/api/desk/memory`); forgetting a person forgets the notes kept on them as a
person, not those on their accounts.

Who may ask lists Slack user ids or Feishu open ids. Neither kind has been
tried against a real workspace yet.

### Sharing a Desk

On the People page the owner can share their Desk with other accounts on the
same server (by login). Someone it is shared with picks it in the Desk menu at
the top of the sidebar and then sees its work, messages for the owner and
forecasts, and can act on them: tell, stop or rerun a Work, answer a relay,
review a forecast, name people and keep notes. What they do is recorded under
their own account. Sources, rules and who shares the Desk stay the owner's,
and asking tnega for new work stays on each person's own Desk; work runs in
the owner's folder with the owner's keys. A member can leave; the owner can
stop sharing at any time.

### Mail and calendar (preview)

Both are off until `VIRGA_SOURCES` lists `mail` or `calendar`. Neither needs a
public URL: each Source is held once in the cluster, like Socket Mode.

- **Mail (IMAP).** Add the Source with the mailbox's address, its IMAP server
  (TLS on port 993), the login, and your mail server's name as it signs its
  `Authentication-Results` headers (open any message's headers: Gmail's is
  `mx.google.com`; a subdomain of the name counts too). Save an app password
  as `MAIL_PASSWORD` in the person's folder secrets. New mail in the folder
  (`INBOX` by default) becomes a Signal on its thread; mail sent to the
  address is a direct request, mail where it is in Cc a mention. A sender is
  who they say only when that header says DMARC, or DKIM for the From domain,
  passed; otherwise they are `unverified:<address>`, which nobody lists. Mail
  from lists and auto-replies counts as a bot's. Nothing is ever sent: each
  reply (not the "on it") is saved in the Drafts folder, on the thread, for you
  to read, change and send. Who may ask lists email addresses.
- **Calendar (CalDAV).** Add the Source with the calendar collection's URL
  (https), the login and, optionally, your own calendar address and how many
  days ahead to read (14). Save an app password as `CALDAV_PASSWORD`. Every 5
  minutes it reads the coming days (the server expands repeating events); an
  event new or changed since the Source was added becomes a Signal on that
  event, saying when, where, who organizes it and whether you have answered.
  An invitation can name anyone as organizer, so an event never addresses
  tnega: it reaches a Work only through an admission row in Rules and a
  written rule. tnega never changes the calendar.


## Upgrades, backups and restores

A Virga server keeps its state in these places (defaults shown):

- the Postgres database: Desks, Works, sessions, accounts, sealed secrets;
- `~/.tnega/server/server.env`: `DATABASE_URL`, and `TNEGA_MASTER_KEY`, which
  unseals every saved secret (and `tls/` beside it on a gateway setup);
- the members folder (`TNEGA_MEMBERS_ROOT`, default `~/.tnega/server/members`):
  each person's Desk folder and workspaces;
- the rest of `~/.tnega` (`TNEGA_HOME`): image blobs the sessions point at
  (`blobs/`) and the boards of projects outside the members folder
  (`workspaces/`);
- the model settings, `~/.config/tnega/config.json`, if you made one.

The server backs all of them up once a day by itself into `VIRGA_BACKUP_DIR`
(default `~/.tnega/backups`, left out of its own copy) and keeps the newest
`VIRGA_BACKUP_KEEP` (default 7). One file holds the database (`pg_dump -Fc`,
which must be installed: `pnpm virga doctor` checks), the members folder, the
server folder with `server.env` and the rest of `~/.tnega`. Because it holds
`TNEGA_MASTER_KEY`, keep backup files private, and copy them off the machine.
`VIRGA_BACKUP=off` turns the daily backup off. With several servers on one
database, one of them makes it.

Set `VIRGA_BACKUP_PASSPHRASE` to encrypt every backup (AES-256-GCM, the key
made from the passphrase with scrypt; the file ends in `.tgz.enc`). Then a
copy that leaves the machine gives nothing away, and `backup check` and
`restore` need the passphrase (from the same setting, or
`--passphrase-file <file>`). Keep the passphrase somewhere other than the
backups: lost, they cannot be opened.

```sh
pnpm virga backup                   # one now; --to <folder> for elsewhere
pnpm virga backup check             # restores the newest into a scratch database, counts, drops it
pnpm virga restore <file>           # into an empty database and empty folders only
pnpm virga restore <file> --database-url postgres://… --home /srv/tnega   # and sets DATABASE_URL in the restored server.env
```

A restore never overwrites: a database that holds tables or a folder that
holds files is refused. Stop the server, restore, then `pnpm virga doctor &&
pnpm virga server start`. The Desk's health says when backups fail, or when
none was made for two days.

An upgrade is `git pull && git submodule update && pnpm install && pnpm build`,
then a restart. On start the Desk brings its tables to the version the code
expects (`desk_schema`), in one transaction, while other servers on the same
database wait. `pnpm virga doctor` says beforehand which version the database
is at and where it will move. A database that a newer Virga already moved on
is refused rather than misread: run the newer Virga, or restore the backup
taken before it. Before the tables move, the server makes a backup and does
not start if it cannot (fix that, or start once with `VIRGA_BACKUP=off`).

A server stopped at any moment (even `kill -9`) loses no work: every Desk
write is one transaction, and what it asks of Projects and platforms waits in
the effects queue until a server has done it. After a restart, a running
Work's thread picks up where it was, and a reply that was owed is posted.

## Usage, logs and keys

Every five minutes the server adds what each Desk's coordinator and Works used
to a day-by-day count (tokens, and minutes of running turns).
`GET /api/desk/usage?month=2026-12` shows the month, by day and by side. A
Policy's `limits.monthlyTokens` caps a month: past it no new Work starts (a
Work that waits says it waits for the cap), running Works finish, and the
owner is told once. With DeepSeek's own API the count
also carries what it cost at DeepSeek's prices (cache hits, misses and output,
each response at its own time, peak hours doubled; USD). A Policy's
`limits.tokenPrice`, such as `{"perMillion": 2, "currency": "CNY"}`, replaces
that with your own flat price. Either way it is an estimate, not a bill. The month also lists the ten Works that used the most, over all
their runs.

When the model is DeepSeek, the Desk's health shows what is left on the
account (read every ten minutes) and warns below `VIRGA_BALANCE_WARN` (default
10, in the account's currency), before Work stops for lack of credit.
`VIRGA_BALANCE=off` stops the reads. A pull request's page shows its title and
checks as GitHub has them (read at most once a minute).

The Desk writes one line to the server's log for each thing an owner may need
to explain later: a failed effect or reply (and its try), the model going
away and coming back, a cap reached, a Work's end and what it needs. The same
failure repeating is written once every ten minutes.

A reply that carries a key is never posted: the Desk's saved keys, its
Sources' webhook secrets, the server's own keys and anything shaped like a
token (`ghp_…`, `github_pat_…`, `sk-…`, `xox…`, a private key). The Work is
told why, and the owner gets a notice. Commands a Work runs, and Workbench terminals, on the
server's own machine start without the server's environment keys (names ending in
`KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `_PAT`, and database URLs); keys the
person saved still reach a Work's commands. `VIRGA_COMMAND_ENV=all` gives
both the whole environment again.

## Away from the screen

Each person can turn on pushes in the Desk screen on a phone or a computer
(the browser asks first; up to ten devices each). When a Work needs someone,
because it asks a question, waits for Go or is stuck, every device of the
Desk's people gets one push that opens that Work. Devices that the browser
has dropped, and those of someone who no longer shares the Desk, are
forgotten the next time a push goes out. Pushes go only to the browsers' own
push services (Google, Mozilla, Apple, Microsoft); `VIRGA_PUSH_HOSTS` adds
others, comma-separated (`.name` for any host under it). The keys that sign
pushes (VAPID) are made once for the server and kept in its database, and a
reply never carries them. `VIRGA_PUSH_SUBJECT` (a `mailto:` or `https:`
address) is the contact sent with them; the default is the server's public
URL.

The owner can also get one mail a day, at an hour they pick in Rules (UTC).
It lists what needs them, what finished in the last day, what waits to start
and what is running, with a link to the Desk and to each Work (the server's
public URL, or else the address the owner set it from). It needs the server to send
mail: set `VIRGA_SMTP_URL` (such as `smtps://user:pass@smtp.example.com:465`)
and `VIRGA_MAIL_FROM` in server.env. A mail that fails is tried again the
next hour; a day with nothing to say sends nothing. The Desk's health says
whether anything reaches the owner away from the screen: a device with
pushes on, or the daily mail; with neither it says what to turn on.
