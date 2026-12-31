/** Showcase sheet `FAB-002`: one sail drawn in plan and elevation, with the forces it puts into the ground. */
import { modeledSail } from "./supports";
import { FABRIC_CHART_SOURCE, FABRIC_CHART_SPACE, FABRIC_SHEET } from "./ids";
import { FABRIC_SHOWCASE_SAIL } from "./sail-case";

export const FABRIC_SAIL_SHEET_NUMBER = "FAB-002" as const;

const idsFor = (prefix: string) => ({
  sheetId: `${prefix}-sheet-fab002`,
  blockId: `${prefix}-fab002-sail`,
  planViewId: `${prefix}-fab002-plan`,
  elevationViewId: `${prefix}-fab002-elevation`,
});

/** Ids under the default `"fabric"` prefix. */
export const FABRIC_SAIL_IDS = idsFor("fabric");

type Command = Readonly<Record<string, unknown>>;

export function sailShowcaseCommands(prefix = "fabric", levelId = "L1", origin?: { readonly x: number; readonly y: number }): readonly Command[] {
  const ids = idsFor(prefix);
  const { commands, options } = modeledSail(FABRIC_SHOWCASE_SAIL, prefix, levelId, origin);
  const note = (suffix: string, x: number, y: number, width: number, textSize: number, ...paragraphs: readonly (readonly { readonly text: string; readonly bold?: boolean }[])[]): Command => ({
    type: "create_text_note",
    itemId: `${prefix}-fab002-${suffix}`,
    ownerId: ids.sheetId,
    at: { x, y },
    width,
    textSize,
    paragraphs: paragraphs.map((runs) => ({ runs })),
  });
  const chart = (viewId: string, name: string, view: "plan" | "elevation", size: { x: number; y: number }, window: Command, center: { x: number; y: number }): readonly Command[] => {
    const source = (draw: string) => ({ id: draw, source: FABRIC_CHART_SOURCE.sailLines, params: { block: ids.blockId, draw, view, ...(view === "elevation" ? { turn_deg: 45 } : {}) } });
    const line = (id: string, style: Command) => ({ id, source: id, mark: "line", fields: { x: "across", y: "up", series: "line" }, style });
    return [
      {
        type: "create_view",
        viewId,
        name,
        viewType: "chart",
        props: {
          discipline: "structure",
          chart: {
            v: 1,
            space: FABRIC_CHART_SPACE.sailView,
            spaceOptions: { view, ...window },
            size,
            legend: "none",
            sources: ["net", "stays", "masts", "pins", "ground"].map(source),
            // The elevation leaves the names to the plan: stays stand behind each other in it.
            layers: [
              line("net", { pen: "thin", dash: "solid" }),
              line("stays", { pen: "medium", dash: "dashed" }),
              line("masts", { pen: "heavy", dash: "solid" }),
              { id: "pins", source: "pins", mark: "scatter", fields: { x: "across", y: "up" }, style: { symbol: "circle" } },
              { id: "ground", source: "ground", mark: "scatter", fields: { x: "across", y: "up", ...(view === "plan" ? { label: "label" } : {}) }, style: { symbol: "square" } },
            ],
          },
        },
      },
      { type: "place_viewport", viewportId: `${viewId}-vp`, sheetId: ids.sheetId, viewId, center },
    ];
  };
  return [
    ...commands,
    {
      type: "create_sheet",
      sheetId: ids.sheetId,
      number: prefix === "fabric" ? FABRIC_SAIL_SHEET_NUMBER : `${FABRIC_SAIL_SHEET_NUMBER}-${prefix.toUpperCase()}`,
      name: "ONE SAIL, DOWN TO THE GROUND",
      discipline: "structure",
      group: "Structural",
      sortOrder: 891,
    },
    note("title", 32, 30, 732, 5.5, [{ text: "ONE SAIL, DOWN TO THE GROUND", bold: true }]),
    note("subtitle", 32, 44, 732, 3.1, [
      { text: "Example sail. Move a mast or stay in the model to update the lines and forces. The 120 mm masts and 16 mm stays show assumed diameters only. Check the same case mark on each drawing and table. Heavy lines are masts, dashed lines are stays, thin lines are the cable net, circles are the mast tops, squares are where the forces land." },
    ]),
    {
      type: "add_field_block",
      itemId: ids.blockId,
      sheetId: ids.sheetId,
      at: { x: 406, y: 76 },
      textSize: 2.3,
      block: {
        template: "Sail to ground",
        title: "WHAT REACHES THE GROUND",
        calc: { template: FABRIC_SHEET.sailToGround, options },
        graphics: { maxWidthMm: 358, textSizeMm: 2.3, cellPaddingMm: 1.8 },
      },
    },
    ...chart(ids.planViewId, "Sail plan", "plan", { x: 352, y: 354 }, { across_m: [-7, 7], up_m: [-7, 7] }, { x: 208, y: 253 }),
    ...chart(ids.elevationViewId, "Sail elevation, mast to mast", "elevation", { x: 358, y: 128 }, { across_m: [-9, 9], up_m: [0, 5] }, { x: 585, y: 307 }),
    note(
      "try", 406, 407, 358, 3.1,
      [{ text: "THREE THINGS TO TRY", bold: true }],
      [{ text: "1. Move a stay's foot in toward its mast. The stay pulls harder and the mast is squeezed more." }],
      [{ text: "2. Put a stay on the sail's side of the mast. The sheet refuses, because that stay would have to push." }],
      [{ text: "3. Bring the high corners down level with the low ones. The net goes flat and has no curve left to carry wind." }],
    ),
    note("scope", 32, 530, 732, 3.1, [
      { text: "WHAT THIS IS: ", bold: true },
      { text: "A cable net, not cloth, under one load case with no load factors. Not checked: mast buckling, self-weight, stretch, wind, rain, the corner fittings, the ground anchors and the footings. Compare the forces with your own statics before using them." },
    ]),
  ];
}
