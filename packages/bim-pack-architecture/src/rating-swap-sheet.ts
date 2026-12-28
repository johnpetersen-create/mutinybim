// SPDX-License-Identifier: Apache-2.0
import { asElementId, starterElementType, starterTypeRecord, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { elementRatings, type ElementRatingRead } from "@permitzip/bim-kernel/rated-routes";

/**
 * `architecture.rating_swap` as a live block: every assembly rating one
 * element carries (fire resistance, smoke barrier, sound class and any kind an
 * add-on registers), read from the element, then its type, and with the
 * `typeId` option what a swap to that type would lose or lower. An opening
 * also prints its host wall's ratings. Built on every read from the element,
 * its type, the proposed type and the host, so an edit to any of them redraws
 * it. Read only: the swap is never made here.
 */

export const RATING_SWAP_SHEET_ID = "architecture.rating_swap";

const typeIdOf = (el: BimElement): string | undefined => ("typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined);
const nameOf = (el: BimElement): string => {
  const mark = "mark" in el && typeof el.mark === "string" && el.mark.trim() !== "" ? el.mark : null;
  return mark ?? el.id;
};
const cell = (text: string | null | undefined) => text ?? "not rated";

export function ratingSwapSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "typeId");
  if (unknown.length > 0) return { refused: `The rating swap block takes typeId only; ${unknown.join(", ")} is not an option.` };
  if (o.typeId !== undefined && (typeof o.typeId !== "string" || o.typeId.trim() === "")) return { refused: "typeId is the id of the type to compare with." };
  if (!request.subjectId) return { refused: "Place the rating swap block on an element (a door, window or wall)." };
  const el = model.elements[request.subjectId];
  if (!el) return { refused: `${request.subjectId} is not in the model (deleted?).` };
  const reads: ElementId[] = [el.id];
  const ownType = typeIdOf(el);
  if (ownType) reads.push(asElementId(ownType));
  const now = elementRatings(model.elements, el);
  if (now.unreadType) return { refused: `${nameOf(el)}'s type ${now.unreadType} is not in the model, so its ratings can't be read.` };

  let swap: { readonly name: string; readonly rows: readonly ElementRatingRead[]; readonly losses: readonly string[] } | null = null;
  if (typeof o.typeId === "string") {
    reads.push(asElementId(o.typeId));
    const saved = model.elements[o.typeId];
    const starter = saved ? null : starterElementType(o.typeId);
    const type = saved?.kind === "element_type" ? saved : starter ? starterTypeRecord(starter) : null;
    if (!type) return { refused: `No element type ${o.typeId} in the model or the starter types.` };
    if (type.forKinds && !type.forKinds.includes(el.kind)) return { refused: `${type.name} is a type for ${type.forKinds.map((k) => `${k}s`).join(" and ")}; ${nameOf(el)} is a ${el.kind.replace(/_/g, " ")}.` };
    if (starter?.variant !== undefined && el.kind === "opening" && el.openingType !== starter.variant) {
      return { refused: `${type.name} is for a ${starter.variant}; ${nameOf(el)} is a ${el.openingType}.` };
    }
    const read = elementRatings(model.elements, el, { type, name: type.name });
    swap = { name: type.name, rows: read.ratings, losses: read.losses };
  }

  const hostId = el.kind === "opening" ? el.hostId : undefined;
  const host = hostId ? model.elements[hostId] : undefined;
  if (hostId) reads.push(hostId);
  const hostType = host ? typeIdOf(host) : undefined;
  if (hostType) reads.push(asElementId(hostType));
  const hostRead = host ? elementRatings(model.elements, host) : null;

  const lostCount = swap ? swap.losses.length : 0;
  const who = nameOf(el);
  return {
    template: RATING_SWAP_SHEET_ID,
    title: swap ? `${who} swapped to "${swap.name}": ${lostCount === 0 ? "keeps every rating" : `${lostCount} rating${lostCount === 1 ? "" : "s"} lost or lowered`}` : `${who}: every rating`,
    inputs: [{ key: "losses", label: "Ratings lost or lowered", unit: "1", bind: { from: "typed", value: lostCount }, basis: swap ? `with "${swap.name}" as its type` : "no swap proposed" }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Read, not made", note: "The swap is compared, never made. building.ratings gives the same rows; building.setType makes the swap." },
      { section: "Element, then type", note: "Each rating is the element's own value, else its type's. An own value stays through a swap." },
    ],
    sections: [
      swap
        ? {
            title: "Ratings now and with the proposed type",
            headers: ["Rating", "Now", `With "${swap.name}"`, "Change"],
            rows: swap.rows.map((r) => [r.label, cell(r.text), cell(r.afterText), r.lost ? "LOST" : r.lowered ? "LOWER" : "kept"]),
          }
        : { title: "Ratings now", headers: ["Rating", "Now"], rows: now.ratings.map((r) => [r.label, cell(r.text)]) },
      ...(hostRead && host
        ? [{ title: `Host ${host.kind.replace(/_/g, " ")} ${nameOf(host)}`, headers: ["Rating", "Host"], rows: hostRead.unreadType ? [["(type not in the model)", hostRead.unreadType]] : hostRead.ratings.map((r) => [r.label, cell(r.text)]) }]
        : hostId ? [{ title: "Host", headers: ["Host", "State"], rows: [[hostId, "not in the model"]] }] : []),
      ...(swap ? [{ title: "What the swap loses", headers: ["#", "Loss"], rows: swap.losses.length > 0 ? swap.losses.map((l, i) => [String(i + 1), l]) : [["-", "(none) the swap keeps every rating"]] }] : []),
    ],
    result: { key: "losses", label: "Ratings the swap loses or lowers" },
    reads,
  };
}

export const RATING_SWAP_SHEET: CalcSheetTemplateRow = {
  id: RATING_SWAP_SHEET_ID,
  label: "Type swap: every rating it keeps, loses or lowers",
  discipline: "architecture",
  subjectKinds: ["wall", "opening", "slab", "ceiling"],
  build: (model, request) => ratingSwapSheetSpec(model, request),
};
