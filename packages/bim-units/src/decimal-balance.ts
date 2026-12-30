// SPDX-License-Identifier: Apache-2.0

function decimal(value: number) {
  if (!Number.isFinite(value)) throw new RangeError("Supply finite amounts.");
  const [mantissa = "", exponent = "0"] = String(value).split("e");
  const dot = mantissa.indexOf(".");
  const places = dot < 0 ? 0 : mantissa.length - dot - 1;
  return { digits: mantissa.replace(".", ""), power: Number(exponent) - places };
}

/**
 * Balance signed quantities in the same unit, using the decimal spelling of
 * each supplied number. Compare before rounding the result to a JS number.
 * This is for reported quantities, not a tolerance for measured geometry.
 */
export function decimalBalance(amounts: readonly number[], tolerance = 0) {
  if (tolerance < 0) throw new RangeError("Supply a nonnegative tolerance.");
  const limit = decimal(tolerance);
  const terms = amounts.map(decimal);
  const power = terms.reduce((p, term) => Math.min(p, term.power), limit.power);
  const scaled = (term: ReturnType<typeof decimal>) => BigInt(term.digits + "0".repeat(term.power - power));
  let balance = BigInt(0);
  for (const term of terms) balance += scaled(term);
  const bound = scaled(limit);
  const total = Number(`${balance}e${power}`);
  if (!Number.isFinite(total)) throw new RangeError("Balance exceeds the supported range.");
  return { total, negative: balance < BigInt(0), withinTolerance: balance >= -bound && balance <= bound };
}
