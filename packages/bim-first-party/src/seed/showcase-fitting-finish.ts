// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState, RunSize } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, north of the M-209 jogs.
const X0 = 420_000;
const Y0 = 310_000;
/** The height every run is drawn at, above Level 1. */
const HEIGHT_MM = Math.round(4 * FT);
const LEG = Math.round(5 * FT);
/** Each L stands this far north and east of the last, so the four sit side by side from the south-east. */
const STEP = Math.round(7 * FT);
const SCALE = 24;
const VIEW_AT = { x: 400, y: 330 };

export const FITTING_FINISH_PIPE_SYSTEM = "sys-m221-condensate";
export const FITTING_FINISH_DUCT_SYSTEM = "sys-m221-supply";
export const FITTING_FINISH_SHEET = "sheet-m221";
export const FITTING_FINISH_VIEW = "view-m221-fitting-finish-3d";
export const FITTING_FINISH_VIEWPORT = "vp-m221-fitting-finish-3d";
export const FITTING_FINISH_GROUP = "group-m221-fitting-finish";

export const FINISH_WHITE = "plumbing_gas.pvc_white";
export const FINISH_GALVANIZED = "mechanical.galvanized_duct";
export const FINISH_COPPER = "plumbing_gas.copper_type_l";

const PIPE: RunSize = { shape: "pipe", nominalMm: 4 * IN, material: "pvc" };
const DUCT: RunSize = { shape: "rect", width: Math.round(14 * IN), height: Math.round(10 * IN) };

/** One L per idea, left to right on the sheet. `finishes` are the two straights'; `elbow`, the elbow's own. */
interface FinishL {
  readonly prefix: string;
  /** The words under it on the sheet. */
  readonly label: string;
  readonly domain: "pipe" | "duct";
  readonly finishes: readonly [string, string];
  readonly elbow?: string;
}

/**
 * M-221: a pipe or duct fitting's finish. A: white PVC pipe turns the corner through a white elbow, though only the
 * straights were painted. B: the same for galvanized duct. C: an elbow with a finish of its own keeps it. D: two
 * straights in different finishes leave the elbow in its system's color. Synthetic, on their own systems, far outside
 * the campus and hidden in every other view.
 */
export const FITTING_FINISH_LS: readonly FinishL[] = [
  { prefix: "m221-a", label: "A. White PVC straights; the elbow follows", domain: "pipe", finishes: [FINISH_WHITE, FINISH_WHITE] },
  { prefix: "m221-b", label: "B. Galvanized straights; the elbow follows", domain: "duct", finishes: [FINISH_GALVANIZED, FINISH_GALVANIZED] },
  { prefix: "m221-c", label: "C. White straights; the elbow is copper of its own", domain: "pipe", finishes: [FINISH_WHITE, FINISH_WHITE], elbow: FINISH_COPPER },
  { prefix: "m221-d", label: "D. White and copper straights; the elbow stays its system's color", domain: "pipe", finishes: [FINISH_WHITE, FINISH_COPPER] },
];

export function showcaseFittingFinishRuns(): readonly Command[] {
  return FITTING_FINISH_LS.map(({ prefix, domain }, i): Command => {
    const x = X0 + i * STEP;
    const y = Y0 + i * STEP;
    return {
      type: "route_run", idPrefix: prefix, levelId: "L1", domain, size: domain === "pipe" ? PIPE : DUCT,
      system: domain === "pipe"
        ? { id: FITTING_FINISH_PIPE_SYSTEM, kind: "condensate", name: "Condensate (M-221 demo)" }
        : { id: FITTING_FINISH_DUCT_SYSTEM, kind: "supply_air", name: "Supply Air (M-221 demo)" },
      elevationMm: HEIGHT_MM, insulation: null,
      points: [pt(x, y), pt(x + LEG, y), pt(x + LEG, y + LEG)],
    };
  });
}

/** The finishes, the group, the realistic 3D view, the sheet and its note. Run after `showcaseFittingFinishRuns`. */
export function showcaseFittingFinishSheet(model: ModelState): readonly Command[] {
  const pieces = Object.values(model.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && el.id.startsWith("m221-"));
  const paint = (elementId: string, materialId: string): Command => ({ type: "set_element_values", elementIds: [elementId], values: { "material.id": materialId } }) as Command;
  return [
    ...FITTING_FINISH_LS.flatMap(({ prefix, finishes, elbow }) => [
      paint(`${prefix}-s1`, finishes[0]),
      paint(`${prefix}-s2`, finishes[1]),
      ...(elbow ? [paint(`${prefix}-f1`, elbow)] : []),
    ]),
    { type: "create_group", groupId: FITTING_FINISH_GROUP, name: "M-221 Fitting Finishes", description: "Pipe and duct elbows that take the finish of the runs they join; shown only on M-221.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: pieces.map((el) => el.id), groupId: FITTING_FINISH_GROUP },
    {
      type: "create_3d_view", viewId: FITTING_FINISH_VIEW, name: "3D Realistic: fitting finishes", projection: "perspective", lookFrom: "south_east", fovDeg: 35,
      fit: { region: { min: { ...pt(X0, Y0), z: Math.round(3 * FT) }, max: { ...pt(X0 + 3 * STEP + LEG, Y0 + 3 * STEP + LEG), z: Math.round(5 * FT) } } },
    },
    {
      type: "set_view_properties", viewId: FITTING_FINISH_VIEW,
      props: { discipline: "mechanical", visualStyle: "realistic", detailLevel: "fine", groupDisplay: { [FITTING_FINISH_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: FITTING_FINISH_SHEET, number: "M-221", name: "FITTINGS TAKE THEIR RUNS' FINISH", discipline: "mechanical", group: "Mechanical", sortOrder: 422.5 },
    { type: "place_viewport", viewportId: FITTING_FINISH_VIEWPORT, sheetId: FITTING_FINISH_SHEET, viewId: FITTING_FINISH_VIEW, center: VIEW_AT, scale: SCALE, title: "none" },
    ...FITTING_FINISH_LS.map(({ label }, i): Command => ({
      type: "create_text_note", itemId: `note-m221-${"abcd"[i]}`, ownerId: FITTING_FINISH_SHEET, width: 110,
      at: { x: Math.round(VIEW_AT.x + ((i - 1.5) * STEP * Math.SQRT2) / SCALE - 50), y: VIEW_AT.y + 55 },
      paragraphs: [{ runs: [{ text: label }] }],
    })),
    {
      type: "create_text_note", itemId: "note-m221-fitting-finish", ownerId: FITTING_FINISH_SHEET, at: { x: 45, y: 55 }, width: 560,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: A FITTING LOOKS LIKE THE RUNS IT JOINS (3D VIEW BELOW, LEFT TO RIGHT)", bold: true }] },
        { runs: [{ text: "A: 4\" PVC pipe. Only the two straights were given white PVC; the elbow has no finish of its own and follows them. B: 14\"x10\" duct, the same with galvanized steel." }] },
        { runs: [{ text: "C: the same white pipe with an elbow given copper of its own, which it keeps through a move, a split, a copy or a new fitting type. Taken off again, the elbow turns white like A." }] },
        { runs: [{ text: "D: one straight is white and one is copper. The runs disagree, so the elbow stays in its system's color." }] },
        { runs: [{ text: "From a script: rendering.setMaterial(ctx, ids, materialId) on the straights, or on a fitting to make it differ; null takes a finish off. Example: fitting-finish. In the editor: select the piece and use the Material panel; the finishes show in the 3D view (a printed 3D view is gray). A finish is a look only: sizes, takeoff and pressure loss don't read it." }] },
      ],
    },
  ];
}
