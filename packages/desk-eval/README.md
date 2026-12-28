# @virga/desk-eval

Measures the Desk's agent on a real model: how the coordinator judges and
routes outside requests, and what its Works post back. It runs a whole Desk
(PGlite, the control loop, the engine, the executor adapter, a Project host)
with a stand-in GitHub, sends the cases in `src/scenarios.ts`, and writes
`run.json` (every model call) and `report.md` (a table, then each case).

```sh
pnpm desk-eval                       # all cases on deepseek-v4-flash
pnpm desk-eval --only spam,thanks    # some cases
pnpm desk-eval --model deepseek-v4-pro --out /tmp/eval
```

It needs `DEEPSEEK_API_KEY` (behind a proxy that adds the key, any value
works). It is not part of `pnpm test`: a run costs real tokens and its answers
vary. `test/score.test.ts` checks only the scoring.

Each case says what a good Desk does (`good`); `expect` is the part code can
check: the outcome (accept, forecast, ignore), words a scope must not take
on, the rule an inferred accept relies on, and claims a reply must not make.
Read `report.md` for the rest: whether acks and replies read like a good
colleague's.
