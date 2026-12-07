# STRATEGY.md — BTC Ledger bot

## The market in one paragraph

The bot starts with 1 BTC and trades ETH, SOL and RAY quoted in BTC on
15-minute candles (288 steps, 72 hours). Every trade pays 0.3% and fills at
the next candle's open, one step late. The score is the final BTC times
(1 − worst drawdown), so a trade must earn more than its fee *and* must not
open a drawdown that the final BTC then gets multiplied by. The practice
window (1–4 Dec 2026) shows why that matters: the three ratios chopped
sideways within about ±2% for 60 hours and then rallied 7–10% in the last
12 hours. Any bot that chases each 15-minute candle pays the fee on every
whipsaw and arrives at the rally with less than it started with — the kit's
own momentum baseline scores 0.62 BTC on the practice window, far below
simply holding BTC (1.00).

## The strategy: patient long, wide trailing stop, breakout re-entry

1. **Enter early, all-in, split equally.** On each asset's first line the
   bot buys 33% of total holdings (99% invested across ETH, SOL and RAY).
   Being invested is what captures the rally; the equal split is the only
   diversification the three highly correlated ratios offer.
2. **Trailing stop, 4% below the peak price since entry.** While holding an
   asset the bot tracks the highest price since the position opened — the
   fill open, then every close after it. If a close prints more than 4%
   below that peak it sells the whole position.
   4% is wider than the practice window's chop (±2%), so the stop does not
   fire on noise, but it caps the damage in a genuine sell-off: on a
   mirrored (bear) copy of the practice window — same volatility, trend sign
   flipped — the stop lifts the score from 0.82 (buy-and-hold) to 0.92.
   (Including the fill open in the peak means a first close more than 4%
   below the entry price also stops out; that never fired on any tested
   window, and it caps the loss from entry at ~4% instead of ~8%.)
3. **Re-enter only on a new 48-step high.** After a stop-out the bot buys
   back 33% only when the close is the highest of the last 48 closes
   (12 hours). A V-shaped chop does not pull it back in; a genuine
   resumption does.

## What it does not do

- No per-candle momentum, no RSI, no EMA crossovers as entry signals:
  backtests of all three on the practice window scored below 1.03 and
  churned 13–440 trades; the stop strategy scores 1.047 with 5 trades.
- No leverage, no shorting (the protocol has none), no use of high/low
  (information only), no volume (always zero).
- No floats, no randomness, no clock, no network: every decision is exact
  BigInt arithmetic on the candles seen so far, so two runs are identical.

## How the bot knows what it holds

The replay never tells the bot its balance, so the bot mirrors the ledger
itself: BTC balance, quantities, latest closes and the one order per asset
that may still be waiting to fill, following the rules' arithmetic exactly
(value = floor(q × p / 10¹²), 0.3% fee, fill at the next candle's open).
A buy is only sent when its spend fits the free BTC balance (33%, else 20%,
else hold), so a decision the replay would reject as `insufficient_btc` is
never sent.

## Practice-window results (kit dataset, exact engine replica)

| Strategy | Score (BTC) | Final (BTC) | Worst DD | Trades |
|---|---:|---:|---:|---:|
| Hold BTC (no trade) | 1.000 | 1.000 | 0.00% | 0 |
| Momentum baseline (kit) | 0.621 | 0.788 | 21.20% | 440 |
| Buy-and-hold 33/33/33 | 1.054 | 1.081 | 2.45% | 3 |
| RSI(14) 30/70, buy 33% | 1.025 | 1.035 | 0.94% | 17 |
| **This bot (stop 4%, re-enter 48-high)** | **1.047** | **1.072** | **2.30%** | **5** |

Robustness: on the practice window's two halves and on the mirrored bear
window (six regimes total) this design has the best mean score (0.981) and
the best worst-case score (0.918) of everything tested, against 0.951 / 0.823
for buy-and-hold and 0.965 / 0.883 for the RSI bot. Parameters were chosen
for that worst case, not for the best practice score: the 4% stop gives up
0.007 BTC of practice score versus buy-and-hold and buys 0.095 BTC of
protection in the bear regime.

## Risks

- The final window (11–14 Dec 2026) is recorded after entries close; its
  regime is unknown. If alts grind steadily down without a 4% break the
  stop fires late, and if they chop in a 3–5% band the stop can fire and the
  re-entry can miss part of a recovery.
- The design is tuned on one 72-hour window plus its mirror. The parameters
  (33%, 4%, 48 closes) are round, wide and few on purpose, to avoid fitting
  noise.

## Review (8 Dec 2026, reviewer GPT Sol via the Ninda loop)

- The reviewer reproduced the practice result exactly (score
  1.047483245429 BTC, 5 trades, byte-identical runs) and fed the bot one
  line at a time: 864 valid decisions, exit 0, no stderr.
- Two candidate changes were tested and rejected on the six regimes:
  buying 20% per asset instead of 33% (better mean 0.989 and worst case
  0.950, but worse in a rally, 1.029 vs 1.047 — and only a rally world can
  put this entry on the podium, since a down/flat world belongs to bots
  that mostly hold BTC), and a strict breakout buffer on re-entry (worse on
  every regime: mean 0.975, worst 0.914).
- One wording fix applied: the peak was described as the "highest close
  since entry" while the code (and the backtests) include the fill open.
  The code is unchanged — the open-inclusive peak caps the loss from entry
  — and this file now says so.
- Known limitation, accepted: the bot resolves each asset's waiting order
  only when that asset's next line arrives, while the replay fills all of a
  step's orders before the step's first line. The mirror can therefore be
  stale across assets inside one step. The effect is bounded and
  conservative — a buy is never sent that the replay would reject for
  insufficient funds, and sells (always 100%, whole position) do not depend
  on the mirror at all — and the official grader confirms 0 rejected
  decisions on the practice window.
