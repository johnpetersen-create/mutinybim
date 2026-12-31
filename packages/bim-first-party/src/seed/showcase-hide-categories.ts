// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const FT = 304.8;
const X0 = 860_000;
const Y0 = 700_000;
const pt = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
const SHEET = "sheet-p157";
const GROUP = "group-p157-hide-categories";
/** Left out of the plumbing legend: it is a drafting example. */
export const HIDE_CATEGORIES_SYSTEM = "sys-p157-cw";

/** P-157 (#403): one synthetic room, as a plumbing plan draws it and with its walls hidden. */
export function showcaseHideCategories(): readonly Command[] {
  const view = (id: string, name: string, hide: boolean): Command => ({
    type: "create_view", viewId: `view-p157-${id}`, name, viewType: "floor_plan", crop: { min: pt(-3, -3), max: pt(27, 19) },
    props: { level: "Level 1", discipline: "plumbing", scale: 48, groupDisplay: { [GROUP]: "show" }, ...(hide ? { hiddenCategories: ["walls"] } : {}) },
  });
  const corners = [pt(0, 0), pt(24, 0), pt(24, 16), pt(0, 16)];
  const walls = corners.map((start, i, all): Command => ({ type: "create_element", elementId: `p157-wall-${i + 1}`, kind: "wall", levelId: "L1", placement: { kind: "line", start, end: all[(i + 1) % 4] ?? start }, size: { heightMm: 9 * FT, thicknessMm: 152 } }));
  return [
    ...walls,
    { type: "route_run", idPrefix: "p157-cw", levelId: "L1", domain: "pipe", system: { id: HIDE_CATEGORIES_SYSTEM, kind: "domestic_cold_water", name: "Cold water (P-157 demo)" }, size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, elevationMm: 8 * FT, points: [pt(3, 4), pt(21, 4), pt(21, 13)] },
    { type: "create_group", groupId: GROUP, name: "P-157 Hidden Categories", description: "One room and one pipe; shown only on P-157.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [...walls.map((_, i) => `p157-wall-${i + 1}`), "p157-cw-s1", "p157-cw-f1", "p157-cw-s2"], groupId: GROUP },
    view("a", "A · As the plan draws it", false), view("b", "B · Walls hidden", true),
    { type: "create_sheet", sheetId: SHEET, number: "P-157", name: "CATEGORIES HIDDEN IN A VIEW", discipline: "plumbing", group: "Plumbing", sortOrder: 657 },
    { type: "place_viewport", viewportId: "vp-p157-a", sheetId: SHEET, viewId: "view-p157-a", center: { x: 170, y: 330 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-p157-b", sheetId: SHEET, viewId: "view-p157-b", center: { x: 430, y: 330 }, scale: 48 },
    {
      type: "create_text_note", itemId: "note-p157-hide-categories", ownerId: SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: HIDE A CATEGORY IN ONE VIEW (PLANS BELOW)", bold: true }] },
        { runs: [{ text: "Two plumbing plans of the same synthetic room. A draws the walls halftone as reference. B hides them; the pipe and the model are the same." }] },
        { runs: [{ text: "In a script the option is hide, as in documents.setView(ctx, plan, { hide: [\"walls\"] }). The view stores it as hiddenCategories, and documents.viewSettings reads it back by that name." }] },
        { runs: [{ text: "Give a script helper the stored name and it answers with the option to use." }] },
      ],
    },
  ];
}
