// SPDX-License-Identifier: Apache-2.0

/**
 * What each piece costs at best, and a plan in fractions of a stick.
 *
 * The cutting problem with fractions allowed is a linear program: a column
 * for each way to cut a stick, found as needed by asking which cut is worth
 * more than its stick at the current prices (Gilmore and Gomory, 1961). Its
 * prices prove a floor: when no way to cut any stick is worth more than the
 * stick, no whole plan buys less than the pieces' total price. The prices are
 * checked against every stick before they are used and scaled down until that
 * holds (Farley, 1990), so stopping early or rounding can only lower the
 * floor, never overstate it.
 */

export interface Problem { readonly sizes: readonly number[]; readonly stock: readonly { readonly cost: number; readonly room: number }[] }
export interface Pattern { readonly stock: number; readonly take: readonly number[] }
export interface Prices {
  /** A valid price for each size: any list of pieces costs at least the sum of its own. */
  readonly price: readonly number[];
  /** How often to cut each pattern, in fractions. */
  readonly plan: readonly { readonly pattern: Pattern; readonly times: number }[];
}

/** The most a stick's pieces can be worth, and which. `most` is never too low, even when the search is cut short. */
function worth(sizes: readonly number[], count: readonly number[], price: readonly number[], room: number, effort: number): { take: number[]; value: number; most: number } {
  const order = sizes.map((_, i) => i).filter((i) => (price[i] ?? 0) > 0 && (count[i] ?? 0) > 0).sort((a, b) => (price[b] ?? 0) / (sizes[b] ?? 1) - (price[a] ?? 0) / (sizes[a] ?? 1) || a - b);
  const best = { take: sizes.map(() => 0), value: 0 };
  const take = sizes.map(() => 0);
  let steps = effort;
  let missed = 0;
  /** At best, the rest is filled with fractions of the pieces worth most for their length. */
  const atBest = (k: number, left: number) => {
    let v = 0;
    let room = left;
    for (let j = k; j < order.length && room > 0; j++) {
      const i = order[j] ?? 0;
      const n = Math.min(count[i] ?? 0, room / (sizes[i] ?? 1));
      v += n * (price[i] ?? 0);
      room -= n * (sizes[i] ?? 1);
    }
    return v;
  };
  const go = (k: number, left: number, value: number) => {
    if (value > best.value) { best.value = value; best.take = [...take]; }
    if (k === order.length) return;
    const top = value + atBest(k, left);
    if (top <= best.value * (1 + 1e-12)) return;
    if (steps-- <= 0) { missed = Math.max(missed, top); return; }
    const i = order[k] ?? 0;
    const s = sizes[i] ?? Infinity;
    for (let n = Math.min(count[i] ?? 0, Math.floor(left / s)); n >= 0; n--) { take[i] = n; go(k + 1, left - n * s, value + n * (price[i] ?? 0)); }
    take[i] = 0;
  };
  go(0, room, 0);
  return { ...best, most: Math.max(best.value * (1 + 1e-12), missed) };
}

export function stockPrices(p: Problem, count: readonly number[], rounds = 400, effort = 4000): Prices {
  const m = p.sizes.length;
  // Start with each size alone in the stick that suits it best.
  const basis = p.sizes.map((s, i): Pattern => {
    const fit = p.stock.map((x, stock) => ({ stock, n: Math.min(count[i] ?? 0, Math.floor(x.room / s)), cost: x.cost })).filter((x) => x.n > 0).sort((a, b) => a.cost / a.n - b.cost / b.n)[0];
    return { stock: fit?.stock ?? 0, take: p.sizes.map((_, k) => (k === i ? fit?.n ?? 1 : 0)) };
  });
  const cost = (x: Pattern) => p.stock[x.stock]?.cost ?? 0;
  const inv = basis.map((b, i) => p.sizes.map((_, k) => (k === i ? 1 / (b.take[i] ?? 1) : 0)));
  const times = basis.map((b, i) => (count[i] ?? 0) / (b.take[i] ?? 1));
  let price: readonly number[] = p.sizes.map(() => 0);
  let floor = -1;
  for (let round = 0; round < rounds; round++) {
    const y = p.sizes.map((_, k) => Math.max(0, basis.reduce((n, b, r) => n + cost(b) * (inv[r]?.[k] ?? 0), 0)));
    let scale = 1;
    let enter: Pattern | null = null;
    let gain = 1 + 1e-9;
    p.stock.forEach((stick, stock) => {
      const w = worth(p.sizes, count, y, stick.room, effort);
      if (w.most > 0) scale = Math.min(scale, stick.cost / w.most);
      if (w.value / stick.cost > gain) { gain = w.value / stick.cost; enter = { stock, take: w.take }; }
    });
    const now = scale * y.reduce((n, v, i) => n + v * (count[i] ?? 0), 0);
    if (now > floor) { floor = now; price = y.map((v) => v * scale * (1 - 1e-9)); }
    if (!enter) break;
    const column: Pattern = enter;
    const d = inv.map((row) => row.reduce((n, v, k) => n + v * (column.take[k] ?? 0), 0));
    let out = -1;
    let step = Infinity;
    d.forEach((v, r) => { if (v > 1e-9 && (times[r] ?? 0) / v < step - 1e-12) { step = (times[r] ?? 0) / v; out = r; } });
    const pivot = d[out];
    const row = inv[out];
    if (out < 0 || !pivot || !row) break;
    const turned = row.map((v) => v / pivot);
    inv.forEach((other, r) => { if (r !== out) for (let k = 0; k < m; k++) other[k] = (other[k] ?? 0) - (d[r] ?? 0) * (turned[k] ?? 0); });
    inv[out] = turned;
    times.forEach((t, r) => { times[r] = r === out ? step : Math.max(0, t - step * (d[r] ?? 0)); });
    basis[out] = column;
  }
  return { price, plan: basis.map((pattern, r) => ({ pattern, times: times[r] ?? 0 })) };
}
