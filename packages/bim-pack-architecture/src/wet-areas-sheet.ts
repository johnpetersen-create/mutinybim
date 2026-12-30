// SPDX-License-Identifier: Apache-2.0
import { areaText, asElementId, isLiveElement, isProjectAssetRecord, lengthText, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { wetAreas, type WetArea, type WetAreaStatus, type WetFloor, type WetReviewKind, type WetWallReason } from "./wet-areas";

/** `architecture.wet_areas` as a live block: the membrane each named wet area has in the model, and what a person still has to look at. */
export const WET_AREA_SHEET_ID = "architecture.wet_areas";
const KEYS = ["areas", "heightMm", "source", "assembly"];
const STATUS: Readonly<Record<WetAreaStatus, string>> = { covered: "Covered", uncovered: "Uncovered", not_known: "Not known" };
const REASON: Readonly<Record<WetWallReason | WetFloor["reason"], string>> = {
  membrane: "", no_membrane: "Its layers hold no membrane.", gap: "An opening, an end or its height leaves a gap.", no_layers: "The model doesn't say what it is made of.",
  side_not_stated: "Nothing says which side of it is the exterior.", behind_structure: "The membrane is behind its framing.", opening_not_placed: "An opening in it can't be placed.",
  not_measured: "It can't be measured.", no_floor: "No floor was found here.",
};
const REVIEW: Readonly<Record<WetReviewKind, string>> = { joint: "Joints", open_edge: "Open edges", unclear_edge: "Edges off a wall", penetration: "Things through or fixed on", no_document: "No detail named" };
const READ_KINDS: ReadonlySet<string> = new Set(["wall", "slab", "component", "opening", "run_segment", "part", "level", "zone", "room", "space", "element_type"]);

export const WET_AREA_SHEET: CalcSheetTemplateRow = {
  id: WET_AREA_SHEET_ID,
  label: "Wet areas",
  discipline: "architecture",
  build(model: ModelState, request) {
    const o = request.options ?? {}, unknown = Object.keys(o).filter((k) => !KEYS.includes(k));
    if (unknown.length > 0) return { refused: `Wet areas takes ${KEYS.join(", ")}. ${unknown.join(", ")} is not an option.` };
    if (typeof o.areas !== "string" || typeof o.source !== "string" || (o.assembly !== undefined && typeof o.assembly !== "string")) return { refused: "Give areas (ids with commas between), source and assembly as text." };
    if (typeof o.heightMm !== "number") return { refused: "Give heightMm, how high the membrane must reach, as a number." };
    const { heightMm, source } = o, assembly = o.assembly?.trim(), ids = o.areas.split(",").map((x) => x.trim()).filter((x) => x !== "");
    const read = wetAreas(model, ids.map((id) => ({ id, heightMm, source, ...(assembly ? { assembly } : {}) })));
    if ("refused" in read) return read;
    const units = unitSystemOf(model), bare = (v: number | null): string => (v === null || v === 0 ? "" : areaText(v * 1e6, units));
    const count = (a: WetArea, kind: WetReviewKind) => a.review.filter((r) => r.kind === kind);
    return {
      template: WET_AREA_SHEET_ID,
      title: "Wet areas",
      inputs: [
        { key: "areas", label: "Wet areas read", unit: "1", bind: { from: "typed", value: read.areas.length }, basis: "named for this block" },
        { key: "uncovered", label: "With a measured gap", unit: "1", bind: { from: "typed", value: read.areas.filter((a) => a.status === "uncovered").length }, basis: `membrane to ${lengthText(heightMm, units)}: ${source}` },
        { key: "unknown", label: "Not known", unit: "1", bind: { from: "typed", value: read.areas.filter((a) => a.status === "not_known").length }, basis: "the model doesn't say" },
      ],
      lookups: [], steps: [], checks: [],
      citations: [{ section: "Read from", note: `The layers, walls, floors and runs in the model${assembly ? `, beside ${assembly}` : ""}. Covered means a membrane layer is modeled there. It doesn't say a product suits, was installed or holds water.` }],
      sections: [
        {
          title: "Membrane", headers: ["Wet area name", "Surface", "Coverage status", "Uncovered", "Why"],
          rows: read.areas.flatMap((a) => [
            ...a.walls.map((w) => [a.name, `Wall ${w.wallId}`, STATUS[w.status], bare(w.uncoveredM2), REASON[w.reason]]),
            [a.name, "Floor", STATUS[a.floor.status], bare(a.floor.uncoveredM2), REASON[a.floor.reason]],
          ]),
        },
        {
          title: "For a person to look at", headers: ["Area", "What", "Count"],
          rows: read.areas.flatMap((a) => (["joint", "open_edge", "unclear_edge", "penetration", "no_document"] as const).flatMap((k) => { const n = count(a, k).length; return n > 0 ? [[a.name, REVIEW[k], String(n)]] : []; })),
        },
      ],
      result: { key: "uncovered", label: "With a measured gap" },
      reads: [...new Set([...ids.map(asElementId), ...read.areas.flatMap((a) => [...a.walls.flatMap((w) => [w.wallId, ...w.openingIds]), ...a.floor.floorIds, ...a.review.flatMap((r) => r.ids)])])].filter((id) => model.elements[id] !== undefined),
    };
  },
  // A wall, pipe or floor added later has no id to watch yet.
  additionalReads: () => (el: BimElement) => isLiveElement(el) && (READ_KINDS.has(el.kind) || isProjectAssetRecord(el)),
};
