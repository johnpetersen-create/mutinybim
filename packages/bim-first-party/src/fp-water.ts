// Catch gradual underflow as well as non-finite and rounded-to-zero products.
function normal(value: number) {
  if (!Number.isFinite(value) || Math.abs(value) < 2 ** -1022) throw RangeError("Abnormal hydraulic intermediate");
  return value;
}

export function demandGpm(k: number, minPsi: number) {
  if (normal(k) <= 0 || normal(minPsi) <= 0) throw RangeError("Invalid sprinkler rating");
  return normal(k * Math.sqrt(minPsi));
}
