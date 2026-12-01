# stocks-race bot — core hold + swing trims

[![make.fun · stocks-race-24h-20261201-0400](https://make.fun/badge/stocks-race-24h-20261201-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261201-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261201-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261201-0400/danigbest/stocks-race-24h-20261201/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261201-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261201-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261201-0400/danigbest/stocks-race-24h-20261201/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261201-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261201-0400)

Built for the [make.fun stocks-race-24h-20261201-0400 bounty](https://make.fun/bounty/stocks-race-24h-20261201-0400).

Entry for make.fun "Race a tokenized stock trading bot live for 24 hours"
(`stocks-race-24h-20261201-0400`). Node 22, TypeScript, stdlib only, speaks
`agent-fun/bars-replay/v1` via the vendored shim in `vendor/makefun-bars.ts`.

## Strategy

- **Core hold:** NVDAX and TSLAX at ~45% of equity each from the first bar.
  On the dev window they were the strong, volatile risers (NVDAX +2.28%,
  TSLAX +1.72% in 24h, with ~1–1.5% swings inside 2 hours); QQQX/SPYX
  barely moved, so no capital is parked in them.
- **Swing trims** (one action per symbol per 15 bars, decisions on each
  batch of bars, fills at the next bar's open):
  - 60-min return > +1.0% and position > $150 → sell 1/3 (bank the spike).
  - 60-min return < −0.7% and position < $250 → buy back to 45% (buy the dip).
  - Flat + 60-min return > −0.2% + 240-min return > 0 → re-enter at 45%.
  - 240-min return < −3% → sell half (crash guard for a real regime break).
- **No new buys** in the last 40 bars — a late buy pays a full ~42 bps
  round trip for minutes of drift before the final flatten.
- Max slippage 200 bps per order; buys ≥ $10; deterministic (signals only
  from bar closes — no clock, no randomness, no network).

## How to grade

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kitdir> \
  --bot ~/workspace/makefun/stocks-race-bot --driver process
```

## Files

- `main.ts` — the bot (entrypoint)
- `vendor/makefun-bars.ts` — kit SDK shim, vendored unchanged
- `LICENSE` — MIT
