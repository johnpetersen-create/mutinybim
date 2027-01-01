/**
 * @jest-environment node
 *
 * Showcase S-655: the nails of S-613's panels, drawn where they are counted. And S-653: the holes in S-615's north wall.
 */
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { WOOD_PANELS_IDS as IDS } from "../src/seed/showcase-wood-panels";
import { PANEL_NAILING_SHEET_S655, WOOD_PIECES_IDS, WOOD_SCHEDULES_SHEET_S653 } from "../src/seed/showcase-wood-pieces";
import { sheetProof, type ClassPlanGraphicsRow } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WOOD_PANELS_PLAN_GRAPHICS, woodFabricationOf, woodFabricationSheet, woodPanelsOf, woodPanelsSheet } from "@permitzip/bim-pack-structural";

const model = createShowcaseDemoModel("showcase-s655");
const inPack = <T>(f: () => T): T => withModelStatePacks(model, f);
type PlanCtx = Parameters<NonNullable<ClassPlanGraphicsRow["planGraphics"]>>[1];

it("S-653 lists where each service goes through S-615's north wall, and prints clean", () => {
  const holes = inPack(() => woodFabricationOf(model.elements, model.elements[WOOD_PIECES_IDS.wall]!)!).pieces.flatMap((p) => p.holes);
  const spec = inPack(() => woodFabricationSheet(model, { subjectId: WOOD_PIECES_IDS.wall, options: { show: "holes" } } as never));
  if ("refused" in spec) throw new Error(spec.refused);
  expect(holes.length).toBeGreaterThan(5);
  expect(spec.sections).toHaveLength(1);
  expect(spec.sections![0]!.rows).toHaveLength(holes.length);
  expect(spec.sections![0]!.rows.map((row) => row[1]?.toLowerCase()).sort()).toEqual(holes.map((h) => h.member.toLowerCase()).sort());
  expect(inPack(() => sheetProof(model, WOOD_SCHEDULES_SHEET_S653).findings)).toEqual([]);
});

describe("Showcase S-655", () => {
  it("prints clean", () => {
    expect(inPack(() => sheetProof(model, PANEL_NAILING_SHEET_S655).findings)).toEqual([]);
  });
  it("prints edge and field spacing in the model units and leaves unstated boundary spacing tied to the edges", () => {
    const metric = { ...model, settings: { ...model.settings, unitSystem: "metric" as const } };
    const spec = inPack(() => woodPanelsSheet(metric, { subjectId: IDS.panels, options: { show: "fasteners" } } as never));
    if ("refused" in spec) throw new Error(spec.refused);
    const rows = spec.sections!.find((s) => s.title === "Stated")!.rows;
    expect(rows.map((row) => row.slice(2))).toEqual([["152 mm", "as edges", "305 mm"], ["152 mm", "as edges", "305 mm"]]);
    expect(inPack(() => sheetProof(metric, PANEL_NAILING_SHEET_S655).findings)).toEqual([]);
  });
  it("draws one mark for each nail counted, and none until fine detail", () => {
    const el = model.elements[IDS.panels]!;
    const floors = inPack(() => woodPanelsOf(model.elements, el)!).faces.filter((f) => f.kind === "floor");
    const total = (k: "edge" | "boundary" | "field") => floors.flatMap((f) => f.layout.panels).reduce((n, p) => n + p.nails[k].length, 0);
    const drawn = (detail: "medium" | "fine") => inPack(() => WOOD_PANELS_PLAN_GRAPHICS.planGraphics!(el, { elements: model.elements, detail, levelId: floors[0]!.levelId, scale: 24 } as unknown as PlanCtx)) ?? [];
    const [plain, fine] = [drawn("medium"), drawn("fine")];
    expect(total("edge")).toBeGreaterThan(100);
    expect(total("field")).toBeGreaterThan(100);
    expect(plain.some((g) => g.form === "arc")).toBe(false);
    expect(fine.filter((g) => g.form === "arc")).toHaveLength(total("field") + total("boundary"));
    expect(fine.length - plain.length).toBe(2 * total("edge") + 3 * total("boundary") + total("field"));
  });
  it("adds up to the fasteners to buy, and says how many panels it leaves out of the table", () => {
    const spec = inPack(() => woodPanelsSheet(model, { subjectId: IDS.panels, options: { show: "fasteners" } } as never));
    if ("refused" in spec) throw new Error(spec.refused);
    const r = inPack(() => woodPanelsOf(model.elements, model.elements[IDS.panels]!)!);
    expect(spec.inputs[0]!.bind).toEqual({ from: "typed", value: r.nails.reduce((n, x) => n + x.edge + x.boundary + x.field, 0) });
    const rows = spec.sections!.find((s) => s.title === "On each panel")!.rows;
    const panels = r.faces.reduce((n, f) => n + f.layout.panels.length, 0);
    expect(rows.at(-1)![3]).toBe(`${panels - (rows.length - 1)} more panels`);
  });
});
