# The Desk screen (2026-12)

How Virga's screen (`apps/web`, served at `/virga/`) looks and behaves. Code follows this file;
change it in the same PR as a change to a rule.

Sources: the super-agent "relations" canvas (11-20, `reports/super-agent/relations/`), which Ocean
Rain called "what I want", and its "Scribble for real" row; the look of tnega's own app
(`tnega/docs/design/app.md`, Paper), so the Desk reads as part of the same product. Models: Claude's
app (one calm conversation, a side panel for the thing you work on), Slack's side panel (work behind
a button, beside the chat), Linear's inbox (who has the ball, one line per item).

## Idea

**You talk. It handles. It tells you when it's your move.**

- One conversation with Virga is home. It never goes away and keeps its scroll.
- Work comes onto a **panel** beside it. You open it; Virga never moves you.
- Only what needs you asks for attention. Everything else is a time.

## Name

The product, and the agent you talk to, is **Virga** (title bar, "To Virga", "Virga is on it").
"tnega" names only tnega's own app and server.

## Frame

- One 48 px title bar: the mark and "Virga" (a Desk switch when shared Desks exist), then at the right
  Search (`⌘K` / `Ctrl+K`), the **Work** button with how many need you, and the account menu.
- Below it, two work surfaces on the warm frame, 8 px apart and 8 px from the edges:
  the **conversation** (white, 12 px corners) and, when open, the **panel** (white, 440 px, up to 46%).
- The panel holds one thing at a time: **All work**, **one Work**, or a **How I work** page
  (Sources, People, Rules, Forecast). Its header has Back when there is history and Close.
- Routes: `#desk` (conversation), `#desk/work` (All work open), `#desk/work/<id>` (a Work open),
  `#desk/sources|people|rules|forecast` (that page open). Esc closes the panel (not while typing in a field); focus then returns to the composer.
- Phone (≤ 760 px): the conversation fills the screen; the panel is a full-height sheet over it with
  Back / Close in its header. The title bar keeps the mark, Work and the menu.

## The conversation

- At the top, the greeting (serif, "Good afternoon") and one line of what waits and runs. On the
  first run, three steps instead (connect a Source, say who may ask, ask something).
- Messages from the Desk's Project main timeline: your words in a filled bubble on the right;
  Virga's words as plain text on the left, with markdown. No avatars, no agent bubbles.
- When Virga starts a Work, the message carries a **Work chip** (filled tile: signal, title, one grey
  line, Open). The chip opens the Work on the panel.
- Outside-world messages (`signal` envelopes) are not shown as chat; they arrive as Work or as a
  moment below.
- Virga's decision cards (`request_decision`) are moments too: the question, each option as a lifted
  row with what it does, the recommended one marked.
- A Work out of budget asks "run again or stop?" with two buttons, not a text box.
- **Moments** sit after the last message, above the composer: messages for you (relays: Do it and
  reply / Just reply / Ignore) and Works asking a question (answer inline). They are the only
  rust in the conversation.
- The composer is a raised shell: a scope word on the left ("To Virga", or "To <Work>" while a Work
  is on the panel, with × to go back to Virga), the field, Send. Enter sends, Shift+Enter breaks.
- While Virga answers, its live text streams in; before the first word a quiet "Thinking" line.

- **Virga needs a hand** (owner only): what stops Virga from working (`/api/desk/health`: model, keys,
  reach, replies), at most three lines and one button per page that fixes them. "No sources" is left
  to the first-run steps.
- Only words addressed to you show; the coordinator's briefs to its threads never do.

- **First run**: three steps, each ticked when done, shown until all are done or the person hides
  them; until the first message, three example asks fill the composer when chosen.
- **The Desk's notices** (sender `desk`, such as "A Work is stuck"): a small grey line that names
  the Work as a link; its chip and its moment already show it, so it is not drawn again.

## Work

- **All work** groups by who has the ball: **Your turn** (rust label), **Virga is on it**,
  **Waiting on others**, **Done** (folded to one line with a count). Each row: signal, title
  (heavier when it has news you have not opened; your turn is said by the rust group and bead), one grey line (the question, else the latest report), time.
- **One Work**: title and one state line; the question with an answer field when it asks; then
  what it is doing (its thread's checklist when there is one, else the latest report); its pull
  requests as filled tiles; where it came from (quoted origin, who asked, which rule allowed it);
  your notes and new messages, oldest first; Stop / Run again under a `…` menu. Replies go
  through the composer (its scope is the Work) so there is one place to type.

## How I work

Sources, People, Rules and Forecast open on the panel too (wide: 640 px). Each is a short page:
the panel's title, one grey line on what it is for, then short sections of filled cards
(`styles/how.css`: `d-page`, `d-part`, `d-card`). A card says one thing per line: a title and
its state in a few words at the end, one sentence of what it does, one grey note. Long how-to
text stays in the add form or folds away (`d-howto`). Buttons are words (Remove, Forget, Right,
Wrong), never icons. Saving rules uses one save bar at the bottom of the panel.

- **Sources**: each source, then **Keys** (owner only): the tokens Virga answers with, saved,
  replaced or forgotten (forgetting asks first), never shown back.
- **Forecast**: the mode first (Off / Watch / Act; read only for a member), then what waits for
  your call, then each rule's record as small ink squares (right filled, wrong lighter, not
  reviewed lightest); reviewed forecasts are folded.
- **People**: people you know first, sharing the Desk last.
- A Work says when a reply on its thread is not getting through, or was given up.

## Your move

What needs you is one block above the composer, not cards in the log: the log is the history,
this is the inbox. Its head says how many ("3 things need you", with **Hide**); each row is the
Work (or the person, for a message for you), one line of what it wants, and small word buttons:
the Work's own answers when it offered some, **Answer** (or **Other answer**), **Run again**,
**Stop it** (which asks first, as on the Work's page). An answer box opens only on **Answer**,
one at a time, and takes focus, so there is never more than one place to type besides the
composer. More than two things (on a phone, more than one) start folded to one line naming
them; **Show** opens it. Notices in the log fold away once their Work has moved on; only the
latest per Work stays, and notices in a row become one line ("2 Works need you: …").

## One count

"Needs you" has one meaning everywhere (the Work button, the greeting, Your move, notices): a Work
that asks, is stuck, failed or could not reach its thread, and a message for you. A Work ready to
look at does not need you; the greeting counts it apart ("Six are ready to look at"). Your move
names its parts ("Two Works and a message need you"). In the conversation, Work chips with nothing
said between them are one row; past three settled ones (ready to look at, done, waiting on
others) fold into one line that counts them ("8 Works: 6 ready to look at, 2 done", **Show**),
while what needs you or runs stays a chip.

A reply Virga held back because it carried a key (`heldReply`) says so: "Virga held back a reply",
what it carried, that nothing left the server; Run again is not the main button.

## Waiting for a slot

A Work accepted while every slot is taken is not "Starting" and not running: its signal is a time,
not the working bead, its state is "Waiting for a free slot", its row says "Starts when a running
Work ends", and the greeting counts it apart ("One piece of work waits for a free slot"). Its page
says how many run at once, lists the Works holding the slots (links, where Stop is), and offers
**Allow more at once** (Rules). A Work that waits because the month's token cap is used up
(`waitingFor: 'cap'`) says that instead ("Waiting: the month's token cap is used up"), offers
**Change the cap** and **See usage**, and the greeting counts it apart again.

## Messages for you, from someone who may not ask

Nothing is the default: **Just reply** comes first, all three buttons look alike, and **Do it and
reply** asks first ("Do what mallory asked?", with their words), since Virga then acts with your
permissions. When Virga marks the message as risky (`risk`), the warning is the row's first line, in
rust, and the confirm button is the danger one.

## Connecting a Source

"Add a source" anywhere (the first-run step, the empty Sources page) opens the add form itself,
not a page with another button. An empty Sources page lists the kinds as word buttons (GitHub,
Slack, …), one press to the form. Once added, the card says where to point it and offers the next
step, **Say who may ask**, while no one may yet. Each Source then says whether it hears anything:
"Last heard 3 min ago", or "Nothing heard yet. Mention the bot on an issue to check." (a paused Source
says neither).

## Usage

How I work → **Usage** (the owner's; members do not see it) answers "what did this cost me":
one number for the month ("19.2 million tokens"), then about how much in money when Rules hold
a price, the hours of work, and how much went to Works against Virga's own conversation. With a
monthly cap, a thin line and "64% of the 30 million token cap"; once it is used up the line and
its sentence turn rust (it needs you) and say what happens: new Work waits, running Work
finishes. **Change the cap** goes to Rules, where the cap and the price sit beside the other
limits (empty means none; saving Rules keeps them). By day is one quiet bar per day, darker on
hover or focus, each named for screen readers, with **Show as a table**. **Earlier** / **Later**
step through months. Under the number, the model account's balance when the server can read it
(health line `balance`: "¥41.20 left on the model account"), rust once it is low, so credit
running out is seen before it does. **Works that used the most** lists the month's top Works
(across all their runs) with tokens, cost and time, each a link to the Work. Usage changes about every minute while a Work runs; only this page reads
again on it, not the whole Desk.

## Finding a Work

You rarely remember a Work's exact title. Find a work (and Ctrl K) matches any word you remember:
the title, who asked ("dana"), where ("#212", the repo), its scope and what it reported, its
handoff included (what changed, how it was checked, what is left). "Quoted words" match as one
phrase; `#7` is found only as an issue or pull request number, and any number only whole (7 is not
71). The box shows once there are more than three Works. Every
word must appear somewhere; title matches come first. While you search, the list is one list,
best first, with finished Works among the rest, and a row whose title does not show why it
matched says where instead ("Asked by Dana", "pull request #212", or a few words of a report).
The server sends only the latest 100 finished Works; a search reads the older ones by itself
and says so ("Looking in older work too…"). The status line counts what it found, or says what
to try when it found nothing.

## A finished Work

A Work that ended opens on its **Result**, not its history: how it ended and when, how long after
it was asked ("Merged Dec 29, 5:29 AM, 2 hours after it was asked"), the reason when there is
one, its last report in full (what it did), and what its last run used ("Its last run used 18,600
tokens over 4 minutes of work"). A last report that is not Ready is named as such ("Its last
report · Progress"), so a stopped Work's progress note does not read as its result. Its pull
requests follow; its plan folds to one line ("Plan · 3 of 3", **Show**); the Activity below
starts before the last report, so nothing is said twice. Writing to a finished Work (not a
stopped one) picks it up again, and the composer says so ("Ask for more, and it picks this up
again").

## Following a Work

While a Work's thread runs, its page says what the thread is doing this moment ("Running
pg_upgrade --check on the copy"), live from the project stream's `activity` frames, under its
latest report in **Now**, with a working bead; its chip in the conversation and its row in All work say the same in place
of the latest report. The line goes when the thread stops; the report,
the plan and Activity carry the rest. It is not a live region: steps change too often to be read
aloud.

## Answering

One answer box (`Answer.tsx`) in the conversation and on a Work's page:

- When the Work offered a few answers (`ask.options`, two to four, in the owner's words), each is
  a button and one press sends it; the first is the filled one. The box below says "Or say it in
  your own words".
- Once sent on a Work's page, the box gives way to **You answered** and where the answer is (on
  its way, delivered, read), with **Add to it**, and focus moves to it. The Desk clears the
  question when you write, so the page keeps the answer it sent; a newer question opens the box
  again. It also offers **Next: …**, the next Work with a question for you, as an inbox moves on.
  In the conversation the Moment is done once answered and leaves.

## While you were away

Like a mail client or a chat app, Virga keeps what you have seen (in this browser, per Desk,
`lib/seen.ts`): when the conversation was last on screen, and when you last opened each Work.

- **The conversation** shows a quiet "Since you were here" line before the first thing that came
  while you were away (not your own words), and opens there when the news is more than a screen
  long. Back after 15 minutes in another tab counts as being away.
- **The greeting** adds what finished meanwhile ("Two pieces of work finished since you were
  here"), after what is still open.
- **All work**: a Work with news you have not opened (it started, reported, asked, ended or heard
  something; your own notes are not news) has its title in heavier type, as an unread mail; a
  screen reader hears ", new". No dot, no count, no colour.
- **A Work**: "Now" says "new since you last looked" when it is; Activity shows a line where the
  new part starts and never folds it away.
- A Desk opened in a browser for the first time starts with nothing new.

## Stop in plain view

While a Work runs, **Stop** sits at the end of its state line (it still asks first), as on other
agent task pages; once it waits or ends, Stop and Run again live in the `…` menu.

## Screen readers

- axe finds nothing on any page or scene, light or dark, phone or wide (hash links read as skip
  links in the `many` scene; that is a false alarm). A Work chip is named by what it shows, so a
  voice user can say what they see; the Work button reads "Work 2, they need you".
- A reply that is still being retried is a grey note, not a red one: it does not need you. Red
  only once Virga gave up on it.

## At scale

- The conversation draws its latest 120 items; **Show earlier messages** adds 120 more at the top.
- All work offers **Find a work** once it holds more than 12 Works: every word must match the
  title or the state, and finished Works unfold while searching. Esc clears it.
- Preview: the `many` fixture (320 more Works, 600 older messages).

## Jump

Ctrl K (⌘K on a Mac), or **Jump to…** in How I work, opens one raised field over the dimmed
screen. Typing finds Works (in All work's order: your turn first) and the How I work pages; every
word must appear in the title or its state. Arrows move, Enter opens, Esc closes and focus goes
back where it was. With no match it says to ask Virga in the conversation instead.

## Signals

The same as tnega's app: a **water bead** (`Bead`), rust only for "needs you" (a failure too),
an ink bead that wobbles while working (still under `prefers-reduced-motion`), otherwise the time
since it changed in the third grey. The state word is for screen readers and tooltips. Never a flat
round dot, never a filled status pill.

## Look

- Paper tones (`--d-*` in `styles/tokens.css`): warm frame `--d-bg`, white surfaces, ink
  `--d-accent` for the one thing to press, three text greys, `--d-attention` (rust) only for
  "needs you". Light and dark change together; `desk-contrast.test.ts` keeps 7:1 body text and
  4.5:1 for every text role on every surface.
- Geist for words, Fraunces only for the greeting, JetBrains Mono for code.
- No one-pixel outlines on components: cards are filled tiles, buttons are filled, the composer and
  menus are raised on a soft shadow. Dividers between list rows may stay.
- Words before icons; icons are lucide, few, and never alone without an `aria-label`.
- Four layers per part: glance (name + one signal), summary (one grey line), actions (hover or
  focus; always on touch), detail (when opened).
- Motion: 120 / 200 ms, everything respects `prefers-reduced-motion`.

## Preview

`pnpm --filter @virga/web preview:fixtures` runs the screen on made-up data (`fixtures/`), no
server needed; `node apps/web/scripts/shots.mjs` takes the screenshots used in PRs.

## Away from the screen

When the Desk is not in front of you, it still says what needs you, in the browser's own places:

- The tab's title starts with the count of what needs you, "(2) Virga", the same count as Work
  in the title bar. The tab's icon is the cloud with a rust bead while that count is above zero,
  coloured from the current theme's tokens.
- Notifications are opt-in, per browser (How I work, "Notifications"). The browser asks only when
  you choose them. Once on, a Work that newly needs you while the tab is hidden shows one
  notification (at most three at once), titled with the Work and its line, and pressing it opens
  that Work. Nothing is told for what was already waiting when the page loaded. When the server
  pushes (Web Push), turning them on also adds this browser to its devices, so you hear with
  every tab closed; the page then tells nothing itself, so nothing shows twice.
- A daily email (Rules, "A daily email", the owner only): what finished, what needs you and what
  waits, at an hour picked in your own time. When the server cannot send mail, one line says so.
- While nothing would reach you (no device takes pushes, no daily email), the conversation shows
  one grey line above Your move with the ways to fix it ("Turn on notifications", "Set a daily
  email", "Not now" for a week). It is a suggestion, not "Virga needs a hand": no rust.
- The Desk installs as an app (a manifest and a service worker that caches nothing: the Desk is
  live data). On a phone, add it to the home screen and it opens straight to the conversation.
