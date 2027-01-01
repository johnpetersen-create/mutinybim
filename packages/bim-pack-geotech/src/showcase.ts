import { GEOTECH_COMMAND } from "./ids";
import type { BoringLog } from "./log";

export interface GeotechShowcaseOptions {
  readonly levelId: string;
  /** Prefix for every id the commands create. Default `geotech`. */
  readonly idPrefix?: string;
  /** The first hole in plan, model mm. Default: clear of the building and the other Showcases. */
  readonly origin?: { readonly x: number; readonly y: number };
}

/** Two made-up logs in project elevations. The second has a gap, and water readings that disagree. */
export const SYNTHETIC_LOGS: readonly BoringLog[] = [
  {
    name: "B-1", tiltDeg: 0, collar: { elevation: 0, unit: "m", datum: "project" }, depthUnit: "m", totalDepth: 10,
    layers: [
      { top: 0, bottom: 3, description: "Made ground, loose silty sand with brick" },
      { top: 3, bottom: 7.5, description: "Firm grey clay", code: "CL" },
      { top: 7.5, bottom: 10, description: "Dense brown sand", code: "SP" },
    ],
    samples: [{ id: "S1", type: "split spoon", top: 1.5, bottom: 1.95, result: "4-6-9" }],
    water: [{ depth: 2.4, date: "2026-03-02", method: "Open hole, during drilling" }],
    stopped: { reason: "target_depth" },
    source: { document: "Synthetic log B-1, made up for this Showcase" },
  },
  {
    name: "B-2", tiltDeg: 0, collar: { elevation: -0.4, unit: "m", datum: "project" }, depthUnit: "m", totalDepth: 8.2,
    layers: [
      { top: 0, bottom: 1.8, description: "Made ground, loose silty sand" },
      { top: 1.8, bottom: 4, description: "Firm grey clay", code: "CL" },
      { top: 5.5, bottom: 8.2, description: "Very dense gravel", code: "GP" },
    ],
    samples: [{ id: "S1", type: "split spoon", top: 6, bottom: 6.2, result: "50 for 100 mm" }],
    water: [
      { depth: 2.1, date: "2026-03-03", method: "Open hole, during drilling" },
      { depth: 4.6, date: "2026-03-04", method: "Open hole, 24 h" },
      { depth: 3.2, date: "2026-03-17", method: "Standpipe" },
    ],
    stopped: { reason: "refusal", note: "On a boulder or rock" },
    source: { document: "Synthetic log B-2, made up for this Showcase" },
  },
];

/** Two borings and a section 2 m in front of the first. Fresh objects every call. */
export function geotechShowcaseCommands({ levelId, idPrefix = "geotech", origin = { x: 0, y: -220_000 } }: GeotechShowcaseOptions): readonly Record<string, unknown>[] {
  const suffix = idPrefix === "geotech" ? "" : ` [${idPrefix}]`;
  const [first, second] = structuredClone(SYNTHETIC_LOGS) as [BoringLog, BoringLog];
  return [
    { type: GEOTECH_COMMAND.placeBoring, id: `${idPrefix}-b1`, levelId, position: { ...origin }, log: { ...first, name: `${first.name}${suffix}` } },
    { type: GEOTECH_COMMAND.placeBoring, id: `${idPrefix}-b2`, levelId, position: { x: origin.x + 14_000, y: origin.y + 1_500 }, log: { ...second, name: `${second.name}${suffix}` } },
    {
      type: "create_view", viewId: `${idPrefix}-section`, name: `Section through borings${suffix}`, viewType: "section",
      crop: { min: { x: 0, y: -12_500 }, max: { x: 32_000, y: 4_000 } },
      props: { scale: 100, section: { start: { x: origin.x - 8_000, y: origin.y - 2_000 }, end: { x: origin.x + 24_000, y: origin.y - 2_000 }, depthMm: 6_000, direction: 1 } },
    },
  ];
}
