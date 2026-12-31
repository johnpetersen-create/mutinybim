/** @jest-environment node */
import { drawingCaps, applyChangeset, buildSheetSceneFor, canonicalJson, commandSchema, planCommit, renderFieldBlock, withUpgradePolicy, sceneToSvg, sheetDependsOn, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { compareScenarios } from "@permitzip/bim-pack-thermal";
import { createShowcaseDemoModel } from "../src/seed";
import { DESIGN_OPTIONS, DESIGN_OPTIONS_BLOCK, DESIGN_OPTIONS_SHEET } from "../src/seed/showcase-design-options";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-design-options");
}, 300_000);

function blockText(m: ModelState): string {
  const item = m.elements[DESIGN_OPTIONS_BLOCK];
  if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block) throw new Error("Missing the G-975 block.");
  return renderFieldBlock(m, item.block).text;
}

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, DESIGN_OPTIONS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const rowOf = (text: string, label: string) => text.split("\n").find((l) => l.startsWith(`${label} | `))?.split(" | ") ?? [];
const fmt = (v: number, d: number) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

/** A session that commits the way hosts do and can undo. */
class Session {
  readonly log: Changeset[] = [];
  private seq = 0;
  constructor(public head: ModelState) {}
  ok(command: { readonly type: string } & Readonly<Record<string, unknown>>): Changeset {
    const parsed = commandSchema.parse(command);
    this.seq += 1;
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `g975-${this.seq}`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command: parsed }, () => "2026-12-27T00:00:00.000Z", this.log));
    if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, d.changeset))).toBe(canonicalJson(d.model));
    this.head = d.model;
    this.log.push(d.changeset);
    return d.changeset;
  }
}

describe("G-975 design options side by side", () => {
  it("is one sheet with the live block on it", () => {
    expect(model.elements[DESIGN_OPTIONS_SHEET]).toMatchObject({ kind: "sheet", number: "G-975", title: "DESIGN OPTIONS SIDE BY SIDE" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-975")).toHaveLength(1);
    const svg = print(model);
    for (const words of ["Triple glazing", "Heat pump B (RTU-1)", "not compared", "Embodied carbon", "no blended score"]) expect(svg).toContain(drawingCaps(words));
  });

  it("prints the energy figures compareScenarios gives for the same options, and says why the rest isn't compared", () => {
    const text = blockText(model);
    const report = compareScenarios(model, DESIGN_OPTIONS);
    const entries = [report.baseline, ...report.scenarios];
    expect(rowOf(text, "Site energy use intensity, kBtu/sf/yr").slice(1)).toEqual(entries.map((e) => fmt(e.annualEnergy.siteEuiKbtuPerFt2Yr, 2)));
    expect(rowOf(text, "Annual site energy, kWh").slice(1)).toEqual(entries.map((e) => fmt(e.annualEnergy.totalSiteKwh, 0)));
    expect(rowOf(text, "Annual energy cost, USD (tariff estimate)").slice(1)).toEqual(entries.map((e) => fmt(e.annualEnergy.estimatedAnnualEnergyCostUsd, 0)));
    expect(rowOf(text, "Elements changed").slice(1)).toEqual(["—", ...report.scenarios.map((s) => String(s.changedElementIds.length))]);
    // Values only: neither option changes a quantity.
    expect(rowOf(text, "Quantity changes").slice(1)).toEqual(["—", "none (values only)", "none (values only)"]);
    expect(rowOf(text, "First cost").slice(1)).toEqual(["not compared", "not compared", "not compared"]);
    expect(text).toContain("First cost | every column | Prices are private to the company that owns them");
    expect(text).toContain("Embodied carbon | every column | Carbon factors are supplied by the caller and not stored in the model");
    expect(text).toContain("Maintenance | every column | Maintenance rates are private and not stored in the model");
    // Ranked by EUI, lowest first: each option beats the model as it stands.
    const ranked = text.split("\n").find((l) => l.startsWith("Site energy use intensity | "));
    expect(ranked).toBe(`Site energy use intensity | ${report.rankedByEui.map((id) => ({ baseline: "Baseline", "triple-glazing": "Triple glazing", "heat-pump-b": "Heat pump B (RTU-1)" })[id]).join(", ")}`);
    expect(report.rankedByEui.at(-1)).toBe("baseline");
  });

  it("reprints after an edit to a window and prints exactly as before after undo", () => {
    const s = new Session(model);
    const before = print(model);
    const beforeText = blockText(model);
    const reaches = sheetDependsOn(model, DESIGN_OPTIONS_SHEET);
    const window = Object.values(model.elements).find((e) => e.kind === "opening" && Reflect.get(e, "classId") === "arch.window");
    if (!window) throw new Error("The Showcase has no window.");
    // The block reads the whole model: a window far from the sheet still reaches it.
    expect(reaches(window.id, window)).toBe(true);
    const cs = s.ok({ type: "set_element_values", elementIds: [window.id], values: { "architecture.thermal_transmittance": 6 } });
    const afterText = blockText(s.head);
    expect(afterText).not.toBe(beforeText);
    expect(rowOf(afterText, "Envelope UA, W/K")[1]).not.toBe(rowOf(beforeText, "Envelope UA, W/K")[1]);
    expect(print(s.head)).not.toBe(before);
    s.ok({ type: "undo", revision: cs.revision });
    expect(blockText(s.head)).toBe(beforeText);
    expect(print(s.head)).toBe(before);
  });
});
