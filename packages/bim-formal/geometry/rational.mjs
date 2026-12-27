// Exact scalar arithmetic for the off-path reference. Positive, reduced denominators.
const ZERO = Object.freeze({ n: 0n, d: 1n });

export function rat(n, d = 1n) {
  if (d === 0n) throw new RangeError("A rational denominator cannot be zero.");
  if (n === 0n) return ZERO;
  if (d < 0n) { n = -n; d = -d; }
  let a = n < 0n ? -n : n;
  let b = d;
  while (b !== 0n) [a, b] = [b, a % b];
  return { n: n / a, d: d / a };
}

export const zero = ZERO;
export const sign = ({ n }) => n < 0n ? -1 : n > 0n ? 1 : 0;
export const compare = (a, b) => sign({ n: a.n * b.d - b.n * a.d });
export const add = (a, b) => rat(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a, b) => rat(a.n * b.d - b.n * a.d, a.d * b.d);
export const mul = (a, b) => rat(a.n * b.n, a.d * b.d);
export const div = (a, b) => rat(a.n * b.d, a.d * b.n);
export const abs = (q) => q.n < 0n ? rat(-q.n, q.d) : q;
export const text = ({ n, d }) => d === 1n ? n.toString() : n + "/" + d;

export function parseRat(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return rat(BigInt(value));
  if (typeof value !== "string" || value.length > 69) {
    throw new TypeError("Use a safe integer or an exact decimal or fraction string for each coordinate.");
  }
  const fraction = /^(-?[0-9]{1,32})\/([0-9]{1,32})$/.exec(value);
  if (fraction) return rat(BigInt(fraction[1]), BigInt(fraction[2]));
  const decimal = /^(-?)([0-9]{1,32})(?:\.([0-9]{1,32}))?$/.exec(value);
  if (!decimal) throw new TypeError("Write exact coordinates as a decimal or n/d fraction without exponents.");
  const places = decimal[3] ?? "";
  return rat(BigInt(decimal[1] + decimal[2] + places), 10n ** BigInt(places.length));
}
