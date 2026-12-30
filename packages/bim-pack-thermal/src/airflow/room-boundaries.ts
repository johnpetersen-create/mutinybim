// SPDX-License-Identifier: Apache-2.0
import { readEsoSeries } from "../solver/eso-series";
export interface MapRoomBoundariesSpec {
  readonly runId: string;
  readonly eso: string;
  readonly environment: string;
  readonly at: string;
  readonly supplies: readonly { readonly patch: string; readonly node: string; readonly densityKgM3: number }[];
  readonly surfaces: readonly { readonly patch: string; readonly surface: string }[];
}
export interface MapRoomBoundariesResult {
  readonly runId: string;
  readonly environment: string;
  readonly at: string;
  readonly supplies: readonly { readonly patch: string; readonly node: string; readonly temperatureK: number; readonly kgS: number; readonly flowM3s: number }[];
  readonly surfaces: readonly { readonly patch: string; readonly surface: string; readonly temperatureK: number }[];
}

/** EnergyPlus Input Output Reference, Output:Variable at Timestep frequency.
 * One-way prescribed temperatures only. Do not add the same surface heat flux again. */
export function mapRoomBoundaries(spec: MapRoomBoundariesSpec): MapRoomBoundariesResult {
  const { eso, runId, environment, at, supplies, surfaces } = spec;
  const distinct = (keys: readonly string[]) => keys.every(k => k.trim()) && new Set(keys.map(k => k.trim().toUpperCase())).size === keys.length;
  if (!runId.trim() || !supplies.length || !surfaces.length || supplies.length + surfaces.length > 256 ||
      !distinct([...supplies, ...surfaces].map(p => p.patch)) || !distinct(supplies.map(s => s.node)) ||
      !distinct(surfaces.map(s => s.surface))) throw Error("Give a run and distinct supply, surface and patch names (up to 256 patches).");
  const series = readEsoSeries(eso);
  if ("problem" in series) throw Error(series.problem);
  const matches = series.timesteps.flatMap((t,i) => t.environment === environment && t.at === at ? [i] : []);
  const index = matches[0];
  if (matches.length !== 1 || index === undefined) throw Error("Select an environment and time with exactly one match.");
  // Match the series reader's report codes and names, including empty units.
  // A second definition must not bind one patch to another patch's values.
  const dictionary = new Map<string, string | null>();
  const codes = new Set<number>();
  for (const line of eso.split(/\r?\n/)) {
    if (line === "End of Data Dictionary") break;
    const m = /^(\d+),1,([^,]*),(.*?) \[([^\]]*)\] *!TimeStep\b/i.exec(line);
    if (!m || Number(m[1]) < 7) continue;
    const code = Number(m[1]);
    if (!Number.isSafeInteger(code) || codes.has(code)) throw Error("Invalid or repeated EnergyPlus report code.");
    codes.add(code);
    const key = JSON.stringify([(m[2] ?? "").trim().toUpperCase(), (m[3] ?? "").trim().toUpperCase()]);
    dictionary.set(key, dictionary.has(key) ? null : m[4] ?? "");
  }
  const value = (name: string, variable: string, unit: string) => {
    const units = dictionary.get(JSON.stringify([name.trim().toUpperCase(), variable.toUpperCase()]));
    if (units !== unit) throw Error("Request one " + variable + " [" + unit + "] series for " + name);
    const s = series.get(name, variable);
    if ("problem" in s) throw Error(s.problem);
    const result = s.values[index];
    if (result === undefined) throw Error("Missing timestep for " + name);
    return result;
  };
  function temperature(name: string, variable: string) {
    const kelvin = value(name, variable, "C") + 273.15;
    if (!(kelvin > 0)) throw Error("Check temperature at " + name);
    return kelvin;
  }
  return { runId, environment, at,
    supplies: supplies.map(({ patch, node, densityKgM3 }) => {
      const kgS = value(node, "System Node Mass Flow Rate", "kg/s");
      const flowM3s = kgS / densityKgM3;
      if (!Number.isFinite(densityKgM3) || densityKgM3 <= 0 || kgS < 0 || !Number.isFinite(flowM3s)) throw Error("Check density and inlet direction for " + node);
      return { patch, node, kgS, flowM3s, temperatureK: temperature(node, "System Node Temperature") };
    }),
    surfaces: surfaces.map(({ patch, surface }) => ({ patch, surface, temperatureK: temperature(surface, "Surface Inside Face Temperature") })),
  };
}
