// stocks-race bot: core trend-hold + swing trims on the two volatile names.
//
// Strategy (my own design):
//   - Core: hold NVDAX and TSLAX at ~45% of equity each from the first bar.
//     On the dev window both were the strong, volatile risers (NVDAX +2.28%,
//     TSLAX +1.72% over 24h, with ~1-1.5% peak-to-trough swings inside 2h),
//     while QQQX/SPYX barely moved, so the core rides the uptrend.
//   - Swing: every bar, per core symbol, at most one action per 15 bars:
//       * spike trim: 60-min return > +1.0% and position > $150 -> sell 1/3.
//       * dip rebuy: 60-min return < -0.7% and position < $250 -> buy back to 45%.
//       * empty re-entry: flat and 60-min return > -0.2% and 240-min > 0 -> buy 45%.
//       * crash guard: 240-min return < -3% -> sell half (genuine regime break only).
//   - No new buys in the last 40 bars (a late buy would pay a full round trip
//     of fees for minutes of drift before the final flatten).
//   - One bar of latency is built into the protocol: orders decided on a
//     batch fill at the next bar's open, so signals use closes already seen.
//   - Deterministic: signals come only from bar closes; no clock, no random,
//     no network, no files. The hello / batch / orders loop is the shim's.
//
// A round trip costs ~42 bps all-in, so trims only fire on moves clearly
// larger than that (1.0% spike, 0.7% dip), and the core is never churned.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const CORE = ['NVDAX', 'TSLAX'] as const;
const CORE_TARGET_BPS = 4500; // 45% of equity per core asset (cap is 50%)
const SLIPPAGE_BPS = 200; // 2% max move from latest close; 1-min moves are ~10-40 bps
const COOLDOWN_BARS = 15;
const SPIKE_60 = 0.01; // sell 1/3 when up 1% in 60 min
const DIP_60 = -0.007; // buy back when down 0.7% in 60 min
const CRASH_240 = -0.03; // sell half when down 3% in 240 min
const MIN_BUY_USDC = 10_000_000n; // $10, avoid dust orders
const NO_BUY_AFTER_SEQ = 1400;
const USDC = 1_000_000n; // raw units per USDC

// Close history per symbol, as plain numbers (price in USDC, from the raw
// close divided by 10^price_scale). Only ratios are used, so the scale is
// only a normalisation.
const closes = new Map<string, number[]>();
const lastAction = new Map<string, number>();
let initialised = false;

function retAt(symbol: string, n: number): number | null {
  const h = closes.get(symbol);
  if (h === undefined || h.length <= n) return null;
  const now = h[h.length - 1];
  const then = h[h.length - 1 - n];
  if (then <= 0 || now <= 0) return null;
  return now / then - 1;
}

function positionValue(state: BarsState, symbol: string): bigint {
  const p = state.positions.get(symbol);
  if (p === undefined) return 0n;
  return state.value(symbol, p.qty);
}

await runBars({
  onBatch(state: BarsState, _batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    const orders: OrderInput[] = [];
    const seq = state.seq;

    // Record this bar's close for every symbol we see.
    for (const symbol of state.symbols.keys()) {
      const c = state.close(symbol);
      if (c === null) continue;
      const info = state.symbols.get(symbol);
      const scale = info === undefined ? 8 : info.price_scale;
      const price = Number(c) / 10 ** scale;
      let h = closes.get(symbol);
      if (h === undefined) {
        h = [];
        closes.set(symbol, h);
      }
      h.push(price);
      if (h.length > 400) h.splice(0, h.length - 400);
    }

    // First tradeable bar: deploy the core, 45% of equity into each name.
    if (!initialised) {
      initialised = true;
      for (const symbol of CORE) {
        const target = (state.equity * BigInt(CORE_TARGET_BPS)) / 10_000n;
        const room = state.weightRoom(symbol);
        const spend = target < room ? target : room;
        const cash = state.cash;
        const notional = spend < cash ? spend : cash;
        if (notional >= MIN_BUY_USDC) {
          orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: SLIPPAGE_BPS });
        }
      }
      return orders;
    }

    const canBuy = seq < NO_BUY_AFTER_SEQ;
    for (const symbol of CORE) {
      const r60 = retAt(symbol, 60);
      if (r60 === null) continue;
      const r240 = retAt(symbol, 240);
      const last = lastAction.get(symbol) ?? -1_000_000;
      if (seq - last < COOLDOWN_BARS) continue;
      const pos = state.positions.get(symbol);
      const qty = pos === undefined ? 0n : pos.qty;
      const value = positionValue(state, symbol);

      if (qty > 0n && r240 !== null && r240 < CRASH_240) {
        // Genuine regime break: halve the position, keep the rest for a bounce.
        const sellQty = qty / 2n;
        if (sellQty > 0n && state.value(symbol, sellQty) >= USDC) {
          orders.push({ side: 'sell', symbol, qty: sellQty, max_slippage_bps: SLIPPAGE_BPS });
          lastAction.set(symbol, seq);
        }
        continue;
      }
      if (qty > 0n && value > 150n * USDC && r60 > SPIKE_60) {
        // Spike trim: bank a third after a fast 1% run-up.
        const sellQty = qty / 3n;
        if (sellQty > 0n && state.value(symbol, sellQty) >= USDC) {
          orders.push({ side: 'sell', symbol, qty: sellQty, max_slippage_bps: SLIPPAGE_BPS });
          lastAction.set(symbol, seq);
        }
        continue;
      }
      if (canBuy && value < 250n * USDC && r60 < DIP_60) {
        // Dip rebuy: refill the trimmed core toward 45% of equity.
        const target = (state.equity * BigInt(CORE_TARGET_BPS)) / 10_000n;
        const room = state.weightRoom(symbol);
        let spend = target - value;
        if (spend > room) spend = room;
        if (spend > state.cash) spend = state.cash;
        if (spend >= MIN_BUY_USDC) {
          orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: SLIPPAGE_BPS });
          lastAction.set(symbol, seq);
        }
        continue;
      }
      if (canBuy && qty === 0n && r60 > -0.002 && r240 !== null && r240 > 0) {
        // Flat and the trend is back: re-enter the core.
        const target = (state.equity * BigInt(CORE_TARGET_BPS)) / 10_000n;
        const room = state.weightRoom(symbol);
        let spend = target < room ? target : room;
        if (spend > state.cash) spend = state.cash;
        if (spend >= MIN_BUY_USDC) {
          orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: SLIPPAGE_BPS });
          lastAction.set(symbol, seq);
        }
      }
    }
    return orders;
  },
});
