// SPDX-License-Identifier: Apache-2.0
import { RUN_LINE_CODE_KEY, runLineCode, type Command, type ModelState } from "@permitzip/bim-kernel";

// P-152 (#384): three synthetic drains away from the campus. One is on a condensate system; two share a sanitary system, and one of those prints a code of its own.
const FT = 304.8;
const at = (x: number, y: number) => ({ x: 1_460_000 + x * FT, y: 1_480_000 + y * FT });
const SANITARY = { id: "sys-p152-sanitary", kind: "sanitary", name: "Synthetic sanitary (P-152)" } as const;
const CONDENSATE = { id: "sys-p152-condensate", kind: "condensate", name: "Synthetic condensate (P-152)" } as const;
export const LINE_CODES_SANITARY_SYSTEM = SANITARY.id;
export const LINE_CODES_CONDENSATE_SYSTEM = CONDENSATE.id;
export const LINE_CODES_GROUP = "group-p152-line-codes";
const SHEET = "sheet-p152";
const VIEW = "view-p152-line-codes";

export function showcaseLineCodesRuns(): readonly Command[] {
  const run = (idPrefix: string, y: number, system: typeof SANITARY | typeof CONDENSATE): Command => ({
    type: "route_run", levelId: "L1", domain: "pipe", idPrefix, system, size: { shape: "pipe", nominalMm: 50.8, material: "pvc" },
    slopeInPerFt: 0.25, flow: "with_points", elevationMm: 8 * FT, points: [at(0, y), at(36, y)],
  });
  return [
    run("p152-condensate", 12, CONDENSATE),
    run("p152-labelled", 6, SANITARY),
    run("p152-plain", 0, SANITARY),
    { type: "set_element_values", elementIds: ["p152-labelled-s1"], values: { [RUN_LINE_CODE_KEY]: "CD" } },
  ];
}

export function showcaseLineCodesSheet(model: ModelState): readonly Command[] {
  const own = Object.values(model.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && (e.systemId === SANITARY.id || e.systemId === CONDENSATE.id));
  const printed = (id: string): string => {
    const e = model.elements[id];
    const code = e?.kind === "run_segment" ? runLineCode(model.elements, e) : undefined;
    if (!code) throw new Error(`P-152: ${id} prints no code`);
    return code;
  };
  return [
    { type: "create_group", groupId: LINE_CODES_GROUP, name: "P-152 Synthetic line codes", description: "Separate synthetic drains; shown only on P-152.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: own.map((e) => e.id), groupId: LINE_CODES_GROUP },
    // No discipline on this plan: a plumbing plan leaves condensate out, as its system is mechanical.
    { type: "create_view", viewId: VIEW, name: "Line codes of a system and of one run", viewType: "floor_plan", crop: { min: at(-3, -5), max: at(40, 17) },
      props: { level: "Level 1", scale: 48, showLineCodes: true, groupDisplay: { [LINE_CODES_GROUP]: "show" } } },
    { type: "create_sheet", sheetId: SHEET, number: "P-152", name: "PIPE LINE CODES", discipline: "plumbing", group: "Plumbing", sortOrder: 652 },
    { type: "place_viewport", viewportId: "vp-p152-line-codes", sheetId: SHEET, viewId: VIEW, center: { x: 380, y: 300 }, scale: 48 },
    { type: "create_text_note", itemId: "note-p152-line-codes", ownerId: SHEET, at: { x: 45, y: 55 }, width: 480,
      paragraphs: [
        { runs: [{ text: "A LINE CODE IS A LABEL, NOT A SYSTEM", bold: true }] },
        { runs: [{ text: `1. The top pipe is on a condensate system and prints ${printed("p152-condensate-s1")} by itself; a plan set to plumbing leaves it out, because that system is mechanical. 2. The middle pipe is on the sanitary system and prints ${printed("p152-labelled-s1")}, a code set on that run only. 3. The bottom pipe is on the same sanitary system and still prints ${printed("p152-plain-s1")}.` }] },
        { runs: [{ text: "Slope, sizing and connections follow the system, whatever the label says. Set or reset a run's code in its properties or with routes.setLineCode; the run-line-codes script shows both. These are synthetic pieces, not a complete drainage system." }] },
      ] },
  ];
}
