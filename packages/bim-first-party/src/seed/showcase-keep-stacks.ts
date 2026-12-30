// SPDX-License-Identifier: Apache-2.0
import { collectRunElements, previewRunDelete, type Command, type ModelState, type RunDeletePreview } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, clear of the other demonstration corners.
const X0 = 800_000;
const Y0 = 640_000;

export const KEEP_STACKS_SYSTEM = "sys-p150-condensate";
export const KEEP_STACKS_SHEET = "sheet-p150";
export const KEEP_STACKS_SECTION = "view-p150-keep-stacks";
/** A stands as drawn; B is the same, with its collector taken out and its stacks kept. */
export const KEEP_STACKS_BEFORE = "p150-a";
export const KEEP_STACKS_AFTER = "p150-b";
const SETS = [[KEEP_STACKS_BEFORE, 0], [KEEP_STACKS_AFTER, 36]] as const;
const STACKS = [6, 14, 22] as const;

const pipe = { levelId: "L1", domain: "pipe" as const, system: { id: KEEP_STACKS_SYSTEM, kind: "condensate" as const, name: "Condensate (P-150 demo)" } };
const pvc = (nominalIn: number) => ({ shape: "pipe" as const, nominalMm: nominalIn * IN, material: "pvc" as const });

/** P-150 (#377): two alike condensate collectors, each with three stacks dropping into it. Synthetic, on their own system. */
export function showcaseKeepStacksRuns(): readonly Command[] {
  return SETS.flatMap(([set, east]): Command[] => {
    const x = X0 + east * FT;
    return [
      { type: "route_run", ...pipe, idPrefix: `${set}-col`, size: pvc(4), elevationMm: 4 * FT, slopeInPerFt: 0.125, points: [pt(x, Y0), pt(x + 28 * FT, Y0)] },
      ...STACKS.flatMap((off, i): Command[] => {
        const at = pt(x + off * FT, Y0 + 4 * FT), id = `${set}-st${i + 1}`;
        return [
          { type: "route_run", ...pipe, idPrefix: id, size: pvc(2), elevationMm: 11 * FT, points: [{ ...at, elevationMm: 11 * FT }, { ...at, elevationMm: 6 * FT }], capStart: true } as Command,
          { type: "connect_into", from: [{ elementId: `${id}-s1`, port: "end" }], into: `${set}-col-s1`, idPrefix: `${id}-in` },
        ];
      }),
    ];
  });
}

/** What `routes.deleteRun({ prefix, includeSubBranches: false })` sends for B's collector. */
export function keepStacksDelete(model: ModelState, set: string): Extract<Command, { type: "delete_elements" }> {
  const { elementIds } = collectRunElements(model.elements, { prefix: `${set}-col`, includeSubBranches: false });
  return { type: "delete_elements", ids: [...elementIds], policy: "disconnect" };
}
export const keepStacksPreview = (model: ModelState, set: string): RunDeletePreview => previewRunDelete(model, keepStacksDelete(model, set), [`${set}-col-s1`]);

/** The section and note, quoting A's preview. Run after B's collector is out. */
export function showcaseKeepStacksSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p150-keep-stacks";
  const ids = Object.values(model.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === KEEP_STACKS_SYSTEM).map((el) => el.id);
  const preview = keepStacksPreview(model, KEEP_STACKS_BEFORE);
  if (preview.refused) throw new Error(`showcase: P-150 preview refused: ${preview.refused}`);
  const pieces = preview.kept.reduce((n, run) => n + run.runIds.length, 0);
  return [
    { type: "create_group", groupId, name: "P-150 Collector Removed, Stacks Kept", description: "Two condensate collectors with three stacks each, one collector removed; shown only on P-150.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view", viewId: KEEP_STACKS_SECTION, name: "A as drawn (left), B with its collector removed (right)", viewType: "section",
      crop: { min: pt(0, 2 * FT), max: pt(70 * FT, 13 * FT) },
      props: { discipline: "plumbing", scale: 48, groupDisplay: { [groupId]: "show" }, section: { start: pt(X0 - 3 * FT, Y0 - 3 * FT), end: pt(X0 + 67 * FT, Y0 - 3 * FT), depthMm: 10 * FT, direction: 1 } },
    },
    { type: "create_sheet", sheetId: KEEP_STACKS_SHEET, number: "P-150", name: "COLLECTOR REMOVED, STACKS KEPT", discipline: "plumbing", group: "Plumbing", sortOrder: 650 },
    { type: "place_viewport", viewportId: "vp-p150-keep-stacks", sheetId: KEEP_STACKS_SHEET, viewId: KEEP_STACKS_SECTION, center: { x: 330, y: 340 }, scale: 48 },
    {
      type: "create_text_note", itemId: "note-p150-keep-stacks", ownerId: KEEP_STACKS_SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: TAKE A COLLECTOR OUT AND KEEP ITS STACKS (SECTION BELOW)", bold: true }] },
        { runs: [{ text: "Two alike synthetic condensate collectors, each with three stacks dropping into it. A stands as drawn. B's collector was removed with routes.deleteRun and includeSubBranches false." }] },
        { runs: [{ text: `Preview of the same removal on A (routes.previewDelete): the collector goes with ${preview.alsoRemoved.length} fittings on it, ${preview.kept.length} runs of ${pieces} pieces stay, and ${preview.opens.length} ends open. The preview changes nothing.` }] },
        { runs: [{ text: "Without includeSubBranches false the stacks go too, as before. The keep-stacks script joins the kept stacks to a new collector." }] },
      ],
    },
  ];
}
