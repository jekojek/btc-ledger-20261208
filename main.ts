// BTC Ledger bot: patient long with a wide trailing stop.
//
// Idea (see STRATEGY.md): the 15-minute alt/BTC ratios chop sideways for
// hours and then move several percent in one direction, while every trade
// costs 0.3% and fills a step late. Chasing each candle (the kit's momentum
// baseline) bleeds fees and whipsaws; the edge is to be invested when the
// move comes and to step aside only when a real breakdown happens.
//
//   1. At the start, buy 33% of total holdings into each of ETH, SOL, RAY
//      (99% invested, split equally).
//   2. Per asset, track the highest price since entry (the fill open, then
//      every close). If the close falls more than 4% below that peak, sell
//      the whole position.
//   3. After a stop-out, re-enter with 33% only when the close makes a new
//      48-step (12-hour) high, so a V-shaped chop does not whip the bot back
//      in, but a genuine resumption does.
//
// Everything is exact integer math (BigInt): no floats, no randomness, no
// clock, no I/O besides stdin/stdout, so two runs decide identically.
//
// The protocol (agent-fun/btc-ledger/v1): one JSON candle line in per asset
// per step, one JSON decision out per line, in lockstep, then stdin closes.
//
// The bot mirrors the replay's ledger for itself so it always knows what it
// holds and what it can afford: BTC balance, quantities, latest closes and
// the one order per asset that may still be waiting to fill. A waiting order
// fills at the open of the asset's next candle (the line whose t is exactly
// one step after the decision's t); if the next line for that asset is later,
// the order was rejected and nothing changed. The mirror follows the rules'
// arithmetic exactly: value(q, p) = floor(q * p / 10^12), a 0.3% fee on
// every fill, a buy's spend = floor(E * pct / 100) of total holdings E.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const FEE_NUM = 9970n; // after-fee factor: x * 9970 / 10000
const FEE_DEN = 10000n;
const BUY_PCT = 33;
const SMALL_BUY_PCT = 20;
const SELL_PCT = 100;
const STOP_NUM = 96n; // sell when close * 100 < peak * 96  (4% below peak)
const STOP_DEN = 100n;
const REENTRY_WINDOW = 48; // new-high lookback, in closes (12 hours)
const ENTRY_STEPS = 12; // initial buys only in the first 12 steps (3 hours)

const HOLD_LINE = '{"action":"hold"}\n';

/** One asset's state. */
interface AssetState {
  qty: bigint; // units held, in 10^-12 units
  latest: bigint; // latest close seen, pBTC per unit (0 until the first line)
  peak: bigint; // highest price since the current position opened: the fill open, then closes (0 if flat)
  closes: bigint[]; // last REENTRY_WINDOW closes, oldest first
  pending: { side: 'buy' | 'sell'; amount: bigint; t: number } | null;
  seen: boolean; // at least one line for this asset has arrived
}

const states = new Map<string, AssetState>();
let btc = PBTC; // BTC balance, pBTC
let t0: number | null = null; // close time of the very first line

function stateOf(asset: string): AssetState {
  let s = states.get(asset);
  if (s === undefined) {
    s = { qty: 0n, latest: 0n, peak: 0n, closes: [], pending: null, seen: false };
    states.set(asset, s);
  }
  return s;
}

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const valueOf = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;

/** Total holdings E: BTC balance plus every position at its latest close. */
function equity(): bigint {
  let e = btc;
  for (const s of states.values()) {
    if (s.qty > 0n) e += valueOf(s.qty, s.latest);
  }
  return e;
}

/** BTC still free to spend: balance less the spend of buys waiting to fill. */
function freeBtc(): bigint {
  let waiting = 0n;
  for (const s of states.values()) {
    if (s.pending !== null && s.pending.side === 'buy') waiting += s.pending.amount;
  }
  return btc - waiting;
}

/**
 * Resolve this asset's waiting order against the line now arriving. A fill
 * happened at this candle's open only when this is the very next step; a
 * later line means the order was rejected (no candle) and nothing changed.
 */
function resolvePending(s: AssetState, t: number, open: bigint): void {
  const p = s.pending;
  s.pending = null;
  if (p === null) return;
  if (t !== p.t + STEP_MS) return; // rejected: no candle at the next step
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q === 0n) return; // rejected at the fill: zero quantity
    btc -= p.amount;
    s.qty += q;
    s.peak = open; // filled at the open; the peak starts at the fill price
  } else {
    const gross = valueOf(p.amount, open);
    btc += afterFee(gross);
    s.qty -= p.amount;
    if (s.qty === 0n) s.peak = 0n;
  }
}

/** The largest pct (33, else 20, else none) whose spend the bot can afford. */
function affordablePct(e: bigint): number | null {
  const free = freeBtc();
  for (const pct of [BUY_PCT, SMALL_BUY_PCT]) {
    if ((e * BigInt(pct)) / 100n <= free) return pct;
  }
  return null;
}

/**
 * The decision for one candle line. Malformed lines (never sent by the
 * replay) are answered hold so the bot stays in lockstep whatever comes.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD_LINE;
  }
  if (c === null || typeof c !== 'object') return HOLD_LINE;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD_LINE;
  }
  const tNum = t as number;
  const o = BigInt(open);
  const k = BigInt(close);
  if (t0 === null) t0 = tNum;
  const step = (tNum - t0) / STEP_MS;

  const s = stateOf(asset as string);
  resolvePending(s, tNum, o);
  s.latest = k;
  s.closes.push(k);
  if (s.closes.length > REENTRY_WINDOW) s.closes.shift();
  const firstSeen = !s.seen;
  s.seen = true;

  const held = s.qty > 0n;
  if (held) {
    // Trailing stop: 4% below the highest price since entry.
    if (k > s.peak) s.peak = k;
    if (k * STOP_DEN < s.peak * STOP_NUM) {
      const e = equity();
      const want = (e * BigInt(SELL_PCT)) / 100n;
      let q = (want * PBTC) / k;
      if (q > s.qty) q = s.qty;
      if (q > 0n) {
        s.pending = { side: 'sell', amount: q, t: tNum };
        return '{"action":"sell","pct":100}\n';
      }
    }
    return HOLD_LINE;
  }

  // Flat: the initial buy, in the first ENTRY_STEPS steps.
  if (firstSeen && step < ENTRY_STEPS) {
    const pct = affordablePct(equity());
    if (pct !== null) {
      const e = equity();
      s.pending = { side: 'buy', amount: (e * BigInt(pct)) / 100n, t: tNum };
      return `{"action":"buy","pct":${pct}}\n`;
    }
    return HOLD_LINE;
  }

  // Flat after a stop-out: re-enter only on a new 48-step high.
  if (s.peak === 0n && s.closes.length >= REENTRY_WINDOW) {
    let isHigh = true;
    for (const past of s.closes) {
      if (past > k) {
        isHigh = false;
        break;
      }
    }
    if (isHigh) {
      const pct = affordablePct(equity());
      if (pct !== null) {
        const e = equity();
        s.pending = { side: 'buy', amount: (e * BigInt(pct)) / 100n, t: tNum };
        return `{"action":"buy","pct":${pct}}\n`;
      }
    }
  }
  return HOLD_LINE;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8; a last line
 * with no newline is yielded too. Each is answered before the next is read.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per
  // line in, in lockstep.
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
