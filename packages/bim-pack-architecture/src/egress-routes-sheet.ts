// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, lengthText, unitSystemOf, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { egressRoutes, type EgressRouteSpec, type EgressStatus } from "./egress-routes";

/** `architecture.egress_routes` as a live block: each route a person named, walked again each time the sheet draws. */
export const EGRESS_ROUTE_SHEET_ID = "architecture.egress_routes";
const LENGTH_KEYS = ["widthMm", "doorWidthMm", "longestMm", "longestSharedMm"];
const WORDS: Readonly<Record<EgressStatus, string>> = { continuous: "Continuous", obstructed: "Obstructed", unknown: "Not known" };

/** "Office: 201 > ST-1 > D-9; Store: 105 > D-9" as routes. */
export function parseEgressRoutes(text: string): readonly EgressRouteSpec[] | { readonly refused: string } {
  const out: EgressRouteSpec[] = [];
  for (const part of text.split(";").map((p) => p.trim()).filter((p) => p !== "")) {
    const colon = part.indexOf(":"), name = part.slice(0, Math.max(0, colon)).trim();
    const stops = part.slice(colon + 1).split(">").map((s) => s.trim());
    if (name === "" || stops.length < 2 || stops.some((s) => s === "")) return { refused: `Write a route as "Office: 201 > ST-1 > D-9", with a semicolon between routes. This one can't be read: ${part}` };
    out.push({ name, stops });
  }
  return out;
}

export function egressRouteSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {}, keys = ["routes", "setAside", ...LENGTH_KEYS];
  const unknown = Object.keys(o).filter((k) => !keys.includes(k));
  if (unknown.length > 0) return { refused: `The egress routes take ${keys.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (typeof o.routes !== "string") return { refused: 'Give routes as text, such as "Office: 201 > ST-1 > D-9".' };
  if (o.setAside !== undefined && typeof o.setAside !== "string") return { refused: "Give setAside as ids with commas between." };
  const setAside = (o.setAside ?? "").split(",").map((x) => x.trim()).filter((x) => x !== "");
  const wrong = LENGTH_KEYS.filter((k) => o[k] !== undefined && typeof o[k] !== "number");
  if (wrong.length > 0) return { refused: `${wrong.join(" and ")} must be a number of millimeters.` };
  if (typeof o.widthMm !== "number") return { refused: "Give widthMm, the clear width each route must have." };
  const specs = parseEgressRoutes(o.routes);
  if ("refused" in specs) return specs;
  const opt = (k: string): object => (typeof o[k] === "number" ? { [k]: o[k] } : {});
  const report = egressRoutes(model, { routes: specs, widthMm: o.widthMm, setAside, ...opt("doorWidthMm"), ...opt("longestMm"), ...opt("longestSharedMm") });
  if ("refused" in report) return report;
  const units = unitSystemOf(model), long = (mm: number): string => lengthText(mm, units);
  const nameOf = (id: ElementId): string => { const el = model.elements[id], mark = el && "mark" in el ? el.mark : undefined; return typeof mark === "string" && mark.trim() !== "" ? mark.trim() : id; };
  const some = (ids: readonly string[]): string => `${ids.slice(0, 3).join(", ")}${ids.length > 3 ? ` and ${ids.length - 3} more` : ""}`;
  // List missing links once, keeping the reason on each affected leg. Keep
  // the full explanation when host geometry or a nearby body is also in doubt.
  const links = report.linkedUnread.length ? ` Unread links: ${some(report.linkedUnread)}.` : "";
  const open = report.routes.filter((r) => r.status !== "continuous").length;
  const over = report.routes.filter((r) => r.overLongest === true).length + report.shared.filter((s) => s.over === true).length;
  const limit = (v: unknown): string => (typeof v === "number" ? `${long(v)}, as you gave it` : "not given, so not compared");
  return {
    template: EGRESS_ROUTE_SHEET_ID,
    title: "Egress routes",
    inputs: [
      { key: "width", label: "Clear width", unit: units === "imperial" ? "in" : "mm", bind: { from: "typed", value: units === "imperial" ? o.widthMm / 25.4 : o.widthMm }, basis: typeof o.doorWidthMm === "number" ? `${long(o.doorWidthMm)} in a doorway` : "in doorways too" },
      { key: "over", label: "Over a length you gave", unit: "1", bind: { from: "typed", value: over }, basis: `longest route ${limit(o.longestMm)}; longest shared stretch ${limit(o.longestSharedMm)}` },
      { key: "open", label: "Routes not shown to be continuous", unit: "1", bind: { from: "typed", value: open }, basis: `of ${report.routes.length} named by a person` },
    ],
    lookups: [], steps: [], checks: [],
    citations: [{ section: "Read from", note: `Host geometry 50 mm to 2 m above the floor and openings.${links} Excludes locks, headroom, rails, ramps, signs, lighting and people. No code is applied.` }],
    sections: [
      { title: "Routes", headers: ["Route", "Result", "Length"], rows: report.routes.map((r) => [r.name, WORDS[r.status], r.lengthMm === null ? "Not measured" : `${long(r.lengthMm)}${r.overLongest ? ", over your longest" : ""}`]) },
      {
        title: "Stretch by stretch", headers: ["Route", "From", "To", "Length", "Narrowest", "Basis"],
        rows: report.routes.flatMap((r) => r.legs.map((l) => [
          r.name, l.from, `${l.to}${l.kind === "stair" ? ` by ${l.through.join("")}` : l.through.length > 0 ? ` through ${l.through.join(", ")}` : ""}`, l.lengthMm === null ? "-" : long(l.lengthMm), l.narrowestMm === null ? "-" : long(l.narrowestMm),
          links && l.status === "unknown" && l.lengthMm !== null && !l.linkedNear.length && !report.unreadIds.length
            ? "Not known. Check linked models."
            : `${WORDS[l.status]}. ${l.basis}${l.blockedBy.length > 0 ? ` In the way: ${some(l.blockedBy.map(nameOf))}.` : ""}`,
        ])),
      },
      ...(report.shared.length > 0 ? [{ title: "Routes from one place", headers: ["Routes", "Same until", "Length together"], rows: report.shared.map((s) => [s.routes.join(" and "), s.until ?? "They part at once", `${long(s.lengthMm)}${s.over ? ", over your longest" : ""}`]) }] : []),
      ...(report.unreadIds.length > 0 ? [{ title: "Couldn't be read", headers: ["What", "What to do"], rows: [[some(report.unreadIds), "Look at each. If it isn't in the way, add it to setAside."]] }] : []),
      ...(report.setAsideIds.length > 0 ? [{ title: "Set aside by a person", headers: ["What", "Why"], rows: report.setAsideIds.map((id) => [nameOf(asElementId(id)), "It can't be read. A person said it isn't in the way."]) }] : []),
    ],
    result: { key: "open", label: "Routes not shown to be continuous" },
    reads: [...new Set([...specs.flatMap((r) => r.stops), ...setAside].filter((s) => model.elements[s] !== undefined).map(asElementId))],
  };
}

/** Records that are drawn or named, never stood on or walked into. */
const NOT_STANDING: ReadonlySet<string> = new Set(["view", "sheet", "viewport", "drawing_item", "text_note", "field_block", "schedule", "revision", "zone", "mep_system", "service_link", "group", "material", "phase"]);
export const EGRESS_ROUTE_SHEET: CalcSheetTemplateRow = {
  id: EGRESS_ROUTE_SHEET_ID,
  label: "Egress routes",
  discipline: "architecture",
  build: (model, request) => egressRouteSheetSpec(model, request),
  // Anything placed or moved on a level can close a route.
  additionalReads: () => (el: BimElement) => isLiveElement(el) && (el.kind === "view" ? !!el.props?.references : !NOT_STANDING.has(el.kind)),
};
