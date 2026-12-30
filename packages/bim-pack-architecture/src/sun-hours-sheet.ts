// SPDX-License-Identifier: Apache-2.0
import { affectsSpatialOcclusion, asElementId, isLiveElement, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { PACK_READ_POINT, WHOLE_MODEL_READ_SCOPE, activePackSet } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import type { SunContextOptions, SunShadeBody } from "./sun-context";
import { sunHours, type SunPlaceSpec } from "./sun-hours";

/** `architecture.sun_hours` as a live block: worked out again each time the sheet draws, so it follows the walls and the site. */
export const SUN_HOURS_SHEET_ID = "architecture.sun_hours";
const KEYS = ["date", "over", "points", "levelId", "from", "to", "stepMinutes", "gridMm", "ground", "trees", "neighbors"];
const HOW = 'Give points as "name = x, y" in mm, with an optional height above the level and semicolons between points: "Bench = 1200, 3400, 450; Door = 0, 5000".';

/** A clock hour as 09:10. */
export const clockText = (hour: number): string => { const m = Math.round(hour * 60); return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

/** A block's option holds one value, so the points are a line of text. */
export function parseSunPoints(text: string, levelId: string): readonly SunPlaceSpec[] | null {
  const out: SunPlaceSpec[] = [];
  for (const part of text.split(";").map((x) => x.trim()).filter((x) => x !== "")) {
    const [name, where, ...more] = part.split("=").map((x) => x.trim());
    const [x, y, height, ...rest] = (where ?? "").split(",").map((v) => (v.trim() === "" ? NaN : Number(v)));
    if (!name || more.length > 0 || rest.length > 0 || x === undefined || y === undefined || ![x, y, height ?? 0].every(Number.isFinite)) return null;
    out.push({ name, at: { x, y }, levelId, ...(height === undefined ? {} : { heightMm: height }) });
  }
  return out.length > 0 ? out : null;
}

const point = z.looseObject({ x: z.number(), y: z.number() });
const PLANTS = z.looseObject({
  plants: z.array(z.looseObject({ id: z.string(), name: z.string(), outline: z.array(point), bottomMm: z.number(), topMm: z.number() })),
  notAssessed: z.array(z.looseObject({ id: z.string(), why: z.string() })),
});

/** The site add-on's trees, by the id of its read, so this add-on needs nothing from that one. */
function treesOf(model: ModelState): Pick<SunContextOptions, "bodies" | "notAssessed"> | { readonly refused: string } {
  const plants = PLANTS.safeParse(activePackSet().items(PACK_READ_POINT).find((r) => r.id === "civil.plant_shade")?.run(model, {}, WHOLE_MODEL_READ_SCOPE));
  if (!plants.success) return { refused: "Trees need the site add-on, which this model doesn't use." };
  return treeContext(plants.data);
}

/** Plants as things that cast shade. A model with none says so. */
export function treeContext(read: { readonly plants: readonly Omit<SunShadeBody, "kind" | "source">[]; readonly notAssessed: readonly { readonly id: string; readonly why: string }[] }): Pick<SunContextOptions, "bodies" | "notAssessed"> {
  const none = read.plants.length + read.notAssessed.length === 0;
  return {
    bodies: read.plants.map((p) => ({ ...p, kind: "tree", source: "the plant's stored height and mature spread" })),
    notAssessed: none ? [{ id: "trees", why: "The model has no site plants, so none were counted." }] : read.notAssessed,
  };
}

const MOST_NAMED = 6;
/** A few names, then how many more. */
const named = (all: readonly string[]): string => all.length <= MOST_NAMED ? all.join(", ") : `${all.slice(0, MOST_NAMED).join(", ")} and ${all.length - MOST_NAMED} more`;

export const SUN_HOURS_SHEET: CalcSheetTemplateRow = {
  id: SUN_HOURS_SHEET_ID,
  label: "Hours of direct sun",
  discipline: "architecture",
  build(model: ModelState, request) {
    const o = request.options ?? {}, unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
    if (unknown.length > 0) return { refused: `Hours of direct sun takes ${KEYS.join(", ")}. ${unknown.join(", ")} is not an option.` };
    const wrong = ["date", "over", "points", "levelId", "from", "to", "ground"].filter((k) => o[k] !== undefined && typeof o[k] !== "string");
    if (wrong.length > 0) return { refused: `Give ${wrong.join(", ")} as text.` };
    if ([o.stepMinutes, o.gridMm].some((v) => v !== undefined && typeof v !== "number")) return { refused: "Give stepMinutes and gridMm as numbers." };
    if ([o.trees, o.neighbors].some((v) => v !== undefined && typeof v !== "boolean")) return { refused: "Give trees and neighbors as true or false." };
    const wants = o.trees === true || o.neighbors === true || typeof o.ground === "string";
    const trees = o.trees === true ? treesOf(model) : {};
    if ("refused" in trees) return trees;
    if (typeof o.points === "string" && typeof o.levelId !== "string") return { refused: "Points need levelId, the level they stand on." };
    const points = typeof o.points === "string" && typeof o.levelId === "string" ? parseSunPoints(o.points, o.levelId) : [];
    if (points === null) return { refused: HOW };
    const over = typeof o.over === "string" ? o.over.split(",").map((x) => x.trim()).filter((x) => x !== "").map((x) => {
      // "Terrace = <id>" names the row, as a point's text does.
      const cut = x.lastIndexOf("=");
      return { id: x.slice(cut + 1).trim(), name: x.slice(0, Math.max(cut, 0)).trim() };
    }) : [];
    const read = sunHours(model, {
      date: typeof o.date === "string" ? o.date : "", places: [...over.map((a) => ({ over: a.id, ...(a.name === "" ? {} : { name: a.name }) })), ...points],
      ...(typeof o.from === "string" ? { from: o.from } : {}), ...(typeof o.to === "string" ? { to: o.to } : {}),
      ...(typeof o.stepMinutes === "number" ? { stepMinutes: o.stepMinutes } : {}), ...(typeof o.gridMm === "number" ? { gridMm: o.gridMm } : {}),
      ...(wants ? { context: { neighbors: o.neighbors === true, ...(typeof o.ground === "string" ? { groundId: o.ground } : {}), ...trees } } : {}),
    });
    if ("refused" in read) return read;
    const hours = (h: number): string => h.toFixed(1), zone = read.site.timeZoneOffsetHours;
    const utc = `UTC${zone < 0 ? "-" : "+"}${Math.abs(zone)}`;
    return {
      template: SUN_HOURS_SHEET_ID,
      title: "Hours of direct sun",
      inputs: [
        { key: "possible", label: "Sun above the horizon", unit: "h", bind: { from: "typed", value: Math.round(read.possibleHours * 10) / 10 }, basis: `${read.date}, ${typeof o.from === "string" || typeof o.to === "string" ? `${o.from ?? "0:00"} to ${o.to ?? "24:00"}` : "all day"}` },
        { key: "latitude", label: "Latitude", unit: "deg", bind: { from: "typed", value: read.site.latitudeDeg }, basis: "the site's location" },
        { key: "zone", label: "Clock", unit: "h", bind: { from: "typed", value: zone }, basis: `${utc}, standard time${read.site.timeZoneAssumed ? ", guessed from the longitude" : ""}` },
      ],
      lookups: [], steps: [], checks: [],
      citations: [{ section: "Not counted", note: read.notCounted.join(" ") }],
      sections: [
        {
          title: "Places", headers: ["Place", "Hours", "Least", "Most", "In the sun"],
          rows: read.places.map((p) => [p.name, hours(p.hours), p.elementId === null ? "" : hours(p.minHours), p.elementId === null ? "" : hours(p.maxHours), p.periods.length === 0 ? "Never" : p.periods.map((t) => `${clockText(t.from)} to ${clockText(t.to)}`).join(", ")]),
        },
        ...(read.context ? [{
          title: "Round the building", headers: ["Counted as shade", "Names", "Size from"],
          rows: [
            ...([["ground", "Ground"], ["neighbor", "Neighbouring buildings"], ["tree", "Trees"]] as const).flatMap(([kind, words]) => {
              const of = read.context?.counted.filter((c) => c.kind === kind) ?? [];
              return of.length === 0 ? [] : [[words, named(of.map((c) => c.name)), [...new Set(of.map((c) => c.source))].join("; ")]];
            }),
            ...[...new Set(read.context.notAssessed.map((n) => n.why))].map((why) => ["Not counted", named(read.context?.notAssessed.filter((n) => n.why === why).map((n) => n.id) ?? []), why]),
          ],
        }] : []),
        { title: "Sun", headers: ["Time", "Height", "From true north"], rows: read.sun.filter((s) => s.hour % 3 === 0).map((s) => [clockText(s.hour), `${s.altitudeDeg.toFixed(1)}°`, `${s.azimuthDeg.toFixed(1)}°`]) },
      ],
      result: { key: "possible", label: "Sun above the horizon" },
      reads: [...over.map((a) => a.id), ...(typeof o.levelId === "string" ? [o.levelId] : []), ...(typeof o.ground === "string" ? [o.ground] : [])].map(asElementId),
    };
  },
  // Whatever can shade may be added or moved later, and the site can turn.
  additionalReads: (_model, { options }) => (el: BimElement) => el.kind === "site" || (options?.trees === true && el.kind === "part") || ((affectsSpatialOcclusion(el) || el.kind === "room" || el.kind === "space" || el.kind === "zone") && isLiveElement(el)),
};
