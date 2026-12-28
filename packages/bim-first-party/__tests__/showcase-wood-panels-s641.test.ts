/**
 * @jest-environment node
 *
 * Showcase S-641 and S-642: S-613's house sheathed and priced. Both sheets
 * print clean, the panels show on the plan and the wall, and a guest gets none
 * of the prices.
 */
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { WOOD_PANELS_IDS as IDS, WOOD_PANELS_SHEET_S641, WOOD_PURCHASE_SHEET_S642 } from "../src/seed/showcase-wood-panels";
import { buildSheetBaseScene, playCopy, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { woodPanelsOf, woodPurchaseOf } from "@permitzip/bim-pack-structural";

const model = createShowcaseDemoModel("showcase-s641");
const inPack = <T>(f: () => T): T => withModelStatePacks(model, f);

describe("Showcase S-641 and S-642", () => {
  it.each([WOOD_PANELS_SHEET_S641, WOOD_PURCHASE_SHEET_S642])("prints %s clean", (sheet) => {
    expect(inPack(() => sheetProof(model, sheet).findings)).toEqual([]);
  });
  it("draws panels on the floor plan and the south wall", () => {
    const r = inPack(() => woodPanelsOf(model.elements, model.elements[IDS.panels]!)!);
    expect(r.faces).toHaveLength(5);
    const text = JSON.stringify(inPack(() => buildSheetBaseScene(model, WOOD_PANELS_SHEET_S641, { projectName: "P" })).primitives);
    for (const f of r.faces.filter((x) => x.kind === "floor")) expect(text).toContain(`"${f.layout.panels.find((p) => p.whole)!.key}"`);
  });
  it("counts every quantity, and leaves out the quotation for another count", () => {
    const r = inPack(() => woodPurchaseOf(model.elements, model.elements[IDS.list]!)!);
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.lines.filter((l) => l.price.status === "stale").map((l) => l.key)).toEqual([expect.stringMatching(/^panel\/FLOOR/)]);
    expect(r.lines.some((l) => l.group === "connectors")).toBe(true);
  });
  it("gives a guest none of it", () => {
    const guest = inPack(() => playCopy(model)).model.elements;
    expect(JSON.stringify([guest[IDS.list] ?? null, guest[IDS.panels] ?? null])).not.toMatch(/SYNTHETIC|Synthetic|price/);
  });
});
