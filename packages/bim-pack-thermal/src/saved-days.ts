// SPDX-License-Identifier: Apache-2.0
/** How a design-day run's days and hours are named in the results it saves. Every record names them alike. */

/** The key of a value for the whole day. */
export const SUMMARY_KEY = "day";
export const hourKey = (hour: number): string => `hour_${hour}`;
/** The hour a key names, or null when it isn't an hour's. */
export const keyHour = (key: string): number | null => {
  const [, n] = /^hour_(\d+)$/.exec(key) ?? [];
  return n ? Number(n) : null;
};

/** "07/21 18:05" as 18.0833. */
export function clock(at: string): number {
  const [, h = "0", m = "0"] = /(\d+):(\d+)$/.exec(at) ?? [];
  return Math.round((Number(h) + Number(m) / 60) * 1e4) / 1e4;
}

/** EnergyPlus names a design day "ID - LABEL". The id alone names the mode. */
export function dayNames(days: readonly string[]): ReadonlyMap<string, string> {
  const used = new Set<string>();
  return new Map(days.map((day, i) => {
    const id = (day.split(" - ")[0] ?? "").replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 40);
    const name = /^[A-Za-z]/.test(id) && !used.has(id) ? id : `day_${i + 1}`;
    used.add(name);
    return [day, name];
  }));
}

export const unique = (items: readonly string[]): readonly string[] => [...new Set(items)];

/** A chart's scale from zero, with room above the lines for the legend. */
export function chartAxis(values: readonly number[], steps: readonly number[]): { readonly max: number; readonly step: number } {
  const top = Math.max(1e-9, ...values) * 1.25;
  const step = steps.find((s) => top / s <= 8) ?? top / 8;
  return { max: Math.ceil(top / step) * step, step };
}
