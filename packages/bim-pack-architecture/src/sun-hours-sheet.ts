// SPDX-License-Identifier: Apache-2.0
import { affectsSpatialOcclusion, asElementId, isLiveElement, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { sunHours, type SunPlaceSpec } from "./sun-hours";

/** `architecture.sun_hours` as a live block: worked out again each time the sheet draws, so it follows the walls and the site. */
export const SUN_HOURS_SHEET_ID = "architecture.sun_hours";
const KEYS = ["date", "over", "points", "levelId", "from", "to", "stepMinutes", "gridMm"];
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

export const SUN_HOURS_SHEET: CalcSheetTemplateRow = {
  id: SUN_HOURS_SHEET_ID,
  label: "Hours of direct sun",
  discipline: "architecture",
  build(model: ModelState, request) {
    const o = request.options ?? {}, unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
    if (unknown.length > 0) return { refused: `Hours of direct sun takes ${KEYS.join(", ")}. ${unknown.join(", ")} is not an option.` };
    const wrong = ["date", "over", "points", "levelId", "from", "to"].filter((k) => o[k] !== undefined && typeof o[k] !== "string");
    if (wrong.length > 0) return { refused: `Give ${wrong.join(", ")} as text.` };
    if ([o.stepMinutes, o.gridMm].some((v) => v !== undefined && typeof v !== "number")) return { refused: "Give stepMinutes and gridMm as numbers." };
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
        { title: "Sun", headers: ["Time", "Height", "From true north"], rows: read.sun.filter((s) => s.hour % 3 === 0).map((s) => [clockText(s.hour), `${s.altitudeDeg.toFixed(1)}°`, `${s.azimuthDeg.toFixed(1)}°`]) },
      ],
      result: { key: "possible", label: "Sun above the horizon" },
      reads: [...over.map((a) => a.id), ...(typeof o.levelId === "string" ? [o.levelId] : [])].map(asElementId),
    };
  },
  // Whatever can shade may be added or moved later, and the site can turn.
  additionalReads: () => (el: BimElement) => el.kind === "site" || ((affectsSpatialOcclusion(el) || el.kind === "room" || el.kind === "space" || el.kind === "zone") && isLiveElement(el)),
};
