import type { UnitSystem } from "../../display-units";

/**
 * Metric nominal size (DN, ISO 6708) for the inch nominal sizes below 4".
 * From 4" up, a whole inch size is DN = 25 × inches (4" DN100, 15" DN375, 48" DN1200).
 */
const DN_BELOW_4_IN: ReadonlyArray<readonly [inches: number, dn: number]> = [
  [0.125, 6],
  [0.25, 8],
  [0.375, 10],
  [0.5, 15],
  [0.75, 20],
  [1, 25],
  [1.25, 32],
  [1.5, 40],
  [2, 50],
  [2.5, 65],
  [3, 80],
  [3.5, 90],
];

const IN = 25.4;

/**
 * The DN of a nominal size stored in mm. Sizes are stored as inches × 25.4 (3" is 76.2), so
 * an inch size maps through the ISO 6708 table (3" is DN80, not DN76). A size that is no
 * inch size (a pipe drawn to a metric nominal, such as 110) keeps its own millimetres.
 */
export function nominalDn(nominalMm: number): number {
  const inches = nominalMm / IN;
  const listed = DN_BELOW_4_IN.find(([i]) => Math.abs(i - inches) < 0.001);
  if (listed) return listed[1];
  const whole = Math.round(inches);
  if (whole >= 4 && Math.abs(whole - inches) < 0.001) return whole * 25;
  return Math.round(nominalMm);
}

/** The inch nominal a DN names (DN80 is 3"), from the same table; null when DN is no inch size's. */
export function inchesOfDn(dn: number): number | null {
  const listed = DN_BELOW_4_IN.find(([, d]) => d === dn);
  if (listed) return listed[0];
  return dn >= 100 && dn % 25 === 0 ? dn / 25 : null;
}

/** A nominal size as a metric drawing prints it (`DN80`). */
export function nominalDnText(nominalMm: number): string {
  return `DN${nominalDn(nominalMm)}`;
}

/** A nominal size in the model's units: inches as people say them (`1½"`) or DN (`DN40`). */
export function nominalText(nominalMm: number, units: UnitSystem | undefined, inchText: (mm: number) => string): string {
  return units === "metric" ? nominalDnText(nominalMm) : inchText(nominalMm);
}
