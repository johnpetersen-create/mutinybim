// SPDX-License-Identifier: Apache-2.0
/**
 * Load cases on a footing and the ASCE 7 basic combinations of them, both
 * levels: allowable stress (2.4.1, 2.4.5) for soil and stability, strength
 * (2.3.1, 2.3.6) for concrete. Earth and ground water pressure, H, comes with
 * every one: with its whole factor where it adds, and the soil's own share
 * alone at 0.6 or 0.9 where it holds back another push. Rain, flood, ice,
 * tornado and fluid cases aren't covered. Nothing takes two maxima from cases that
 * don't act together: every combination is worked through whole.
 */
export const FOOTING_CASES = ["dead", "live", "roofLive", "snow", "wind", "windAcross", "seismic", "seismicVertical", "earth", "water", "surcharge", "uplift"] as const;
/** The parts of H on a footing: the soil's push, the water's and the fill load's push, the weight of load on the fill, and water lifting the underside. */
export const EARTH_CASES = ["earth", "water", "surcharge", "uplift"] as const;
export type FootingCase = (typeof FOOTING_CASES)[number];
export type CaseValues = Readonly<Partial<Record<FootingCase, number>>>;
export type LoadingEdition = "2016" | "2022";
export interface LoadCombination { readonly name: string; readonly factors: CaseValues }

/** Wind and seismic act both ways; `windAcross` is a second wind case, never with the first. */
export function combinations(edition: LoadingEdition, level: "allowable" | "strength", present: ReadonlySet<FootingCase>): LoadCombination[] {
  const s22 = edition === "2022", out = new Map<string, LoadCombination>();
  const winds = (["wind", "windAcross"] as const).filter((w) => present.has(w));
  const words: Readonly<Record<FootingCase, string>> = { dead: "D", live: "L", roofLive: "Lr", snow: "S", wind: "W", windAcross: "W2", seismic: "Eh", seismicVertical: "Ev", earth: "H", water: "H", surcharge: "H", uplift: "H" };
  const add = (f: CaseValues) => {
    const kept = FOOTING_CASES.flatMap((c) => { const v = f[c]; return v && present.has(c) ? [[c, v] as const] : []; });
    const name = kept.map(([c, v], i) => `${v < 0 ? "- " : i ? "+ " : ""}${Math.round(Math.abs(v) * 1e4) / 1e4 === 1 ? "" : Math.round(Math.abs(v) * 1e4) / 1e4}${words[c]}`).join(" ");
    if (kept.length) out.set(name, { name, factors: Object.fromEntries(kept) });
  };
  const roofs = (lr: number, s: number): CaseValues[] => [{ roofLive: lr }, { snow: s }];
  const both = (n: number) => [n, -n], held = EARTH_CASES.some((c) => present.has(c));
  if (level === "allowable") {
    const s = s22 ? 0.7 : 1;
    add({ dead: 1 }); add({ dead: 1, live: 1 });
    for (const r of roofs(1, s)) add({ dead: 1, ...r });
    for (const r of roofs(0.75, 0.75 * s)) add({ dead: 1, live: 0.75, ...r });
    for (const w of winds) for (const k of both(1)) {
      add({ dead: 1, [w]: 0.6 * k });
      for (const r of roofs(0.75, 0.75 * s)) add({ dead: 1, live: 0.75, [w]: 0.45 * k, ...r });
      add({ dead: 0.6, [w]: 0.6 * k });
    }
    if (present.has("seismic") || present.has("seismicVertical")) for (const k of both(1)) {
      add({ dead: 1, seismicVertical: 0.7, seismic: 0.7 * k });
      add({ dead: 1, seismicVertical: 0.525, seismic: 0.525 * k, live: 0.75, snow: s22 ? 0.1 : 0.75 });
      add({ dead: 0.6, seismicVertical: -0.7, seismic: 0.7 * k });
    }
  } else {
    const [lead, with_] = s22 ? [1, 0.3] : [1.6, 0.5];
    add({ dead: 1.4 });
    if (held) add({ dead: 0.9 });
    for (const r of roofs(0.5, with_)) add({ dead: 1.2, live: 1.6, ...r });
    for (const r of roofs(1.6, lead)) { add({ dead: 1.2, live: 1, ...r }); for (const w of winds) for (const k of both(0.5)) add({ dead: 1.2, [w]: k, ...r }); }
    for (const w of winds) for (const k of both(1)) { for (const r of roofs(0.5, with_)) add({ dead: 1.2, live: 1, [w]: k, ...r }); add({ dead: 0.9, [w]: k }); }
    if (present.has("seismic") || present.has("seismicVertical")) for (const k of both(1)) {
      add({ dead: 1.2, seismicVertical: 1, seismic: k, live: 1, snow: s22 ? 0.15 : 0.2 });
      add({ dead: 0.9, seismicVertical: -1, seismic: k });
    }
  }
  if (!held) return [...out.values()];
  const [adds, holds] = level === "allowable" ? [1, 0.6] : [1.6, 0.9], say = (k: number) => `${k === 1 ? "" : k}H`, unloaded = present.has("surcharge") || present.has("uplift");
  return [...out.values()].flatMap(({ name, factors }) => [
    { name: `${name} + ${say(adds)}`, factors: { ...factors, earth: adds, water: adds, surcharge: adds } },
    // The load on the fill still pushes, but its weight doesn't help, and the water lifts.
    ...(unloaded ? [{ name: `${name} + ${say(adds)}, no weight on the fill`, factors: { ...factors, earth: adds, water: adds, uplift: adds } }] : []),
    { name: `${name} + ${say(holds)}`, factors: { ...factors, earth: holds } },
  ]);
}

export const combine = (v: CaseValues | undefined, f: CaseValues): number => (v ? FOOTING_CASES.reduce((n, c) => n + (v[c] ?? 0) * (f[c] ?? 0), 0) : 0);
export const casesIn = (...all: readonly (CaseValues | undefined)[]): Set<FootingCase> => new Set(FOOTING_CASES.filter((c) => all.some((v) => v?.[c])));
