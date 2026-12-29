/** @jest-environment node */
import { drawingCaps, applyChangeset, buildSheetSceneFor, canonicalJson, commandSchema, planCommit, renderFieldBlock, withUpgradePolicy, sceneToSvg, sheetDependsOn, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { designValueLedger, designValueSheetSpec } from "@permitzip/bim-pack-thermal";
import { createShowcaseDemoModel } from "../src/seed";
import { DESIGN_VALUE_BLOCK, DESIGN_VALUE_DECISIONS, DESIGN_VALUE_PRICE, DESIGN_VALUE_RECORDS, DESIGN_VALUE_SHEET } from "../src/seed/showcase-design-value";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-design-value");
}, 300_000);

function blockOf(m: ModelState) {
  const item = m.elements[DESIGN_VALUE_BLOCK];
  if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block) throw new Error("Missing the G-977 block.");
  return item.block;
}
const blockText = (m: ModelState) => renderFieldBlock(m, blockOf(m)).text;
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, DESIGN_VALUE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const rowOf = (text: string, label: string) => text.split("\n").find((l) => l.startsWith(`${label} | `))?.split(" | ") ?? [];
const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

/** A session that commits the way hosts do and can undo. */
class Session {
  readonly log: Changeset[] = [];
  private seq = 0;
  constructor(public head: ModelState) {}
  ok(command: { readonly type: string } & Readonly<Record<string, unknown>>): Changeset {
    const parsed = commandSchema.parse(command);
    this.seq += 1;
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `g977-${this.seq}`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command: parsed }, () => "2026-12-27T00:00:00.000Z", this.log));
    if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, d.changeset))).toBe(canonicalJson(d.model));
    this.head = d.model;
    this.log.push(d.changeset);
    return d.changeset;
  }
}

describe("G-977 design value report", () => {
  it("is one sheet with the live block, two decision records and the made-up prices labelled", () => {
    expect(model.elements[DESIGN_VALUE_SHEET]).toMatchObject({ kind: "sheet", number: "G-977", title: "DESIGN VALUE REPORT" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-977")).toHaveLength(1);
    for (const id of DESIGN_VALUE_RECORDS) expect(model.elements[id]).toMatchObject({ kind: "determination" });
    const svg = print(model);
    for (const words of ["Triple glazing on every window", "RTU-1 run as a heat pump", "MADE-UP PRICES", "not compared", "no blended value score"]) expect(svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain(drawingCaps(words));
  });

  it("prints each decision's energy change and energy cost as the ledger reads them, and says why first cost and payback aren't compared", () => {
    const text = blockText(model);
    const ledger = designValueLedger(model, { decisions: [...DESIGN_VALUE_DECISIONS], energyPrice: DESIGN_VALUE_PRICE });
    for (const row of ledger.rows) {
      if (!row.annualEnergy || !row.annualEnergyCost) throw new Error(`Expected energy for ${row.label}.`);
      const cells = rowOf(text, row.label);
      expect(cells[1]).toBe(`${row.recordId} (recorded)`);
      expect(cells[2]).toBe(String(row.changedIds.length));
      expect(cells[3]).toBe("none (values only)");
      expect(cells[4]).toBe(signed(row.annualEnergy.deltaKwh));
      expect(cells[5]).toBe(`USD ${signed(row.annualEnergyCost.delta)}`);
      expect(cells[6]).toBe("not compared");
      expect(cells[7]).toBe("not compared");
      // Each decision uses less energy than the model as it stands.
      expect(row.annualEnergy.deltaKwh).toBeLessThan(0);
    }
    const total = rowOf(text, "Total of the decisions compared");
    expect(total[4]).toBe(signed(ledger.totals.annualEnergy.value?.deltaKwh ?? NaN));
    expect(total[6]).toBe("not compared");
    expect(text).toContain("First cost | every decision | Prices are private to the company that owns them");
    expect(text).toContain("Simple payback | every decision | First cost is not compared.");
    expect(text).toContain("Embodied carbon | every decision | No embodied carbon source is read yet");
    expect(text).toContain("Electricity, per kWh | 0.14");
  });

  it("prints no amount unless the block opts in", () => {
    const { showAmounts: _shown, ...hidden } = blockOf(model).calc?.options ?? {};
    const spec = designValueSheetSpec(model, { options: hidden });
    if ("refused" in spec) throw new Error(spec.refused);
    const text = JSON.stringify(spec.sections);
    expect(text).not.toMatch(/USD [+-]/);
    expect(text).not.toContain("0.14");
    expect(text).toContain("Amounts are not shown: the block's showAmounts option is not set.");
    // kWh are not amounts: they still print.
    expect(spec.sections?.[0]?.rows[0]?.[4]).toMatch(/^-[\d,]+$/);
  });

  it("names options it can't read and refuses a block with no decision", () => {
    const options = { ...blockOf(model).calc?.options, decision3: "{not json", colour: "red", showAmounts: "yes" };
    const spec = designValueSheetSpec(model, { options });
    if ("refused" in spec) throw new Error(spec.refused);
    const unread = spec.sections?.find((s) => s.title === "Options not read")?.rows ?? [];
    expect(unread.map((r) => r[0])).toEqual(["colour", "decision3", "showAmounts"]);
    expect(designValueSheetSpec(model, { options: { decision1: "" } })).toEqual({ refused: expect.stringMatching(/Give at least one decision as decision1.*decision1 \(empty/) });
    expect(designValueSheetSpec(model, { options: { decision1: JSON.stringify({ recordId: "x", from: "model", to: "model" }) } })).toEqual({ refused: expect.stringContaining("compares the model with itself") });
  });

  it("names a decision record that is deleted, and still reads its row", () => {
    const s = new Session(model);
    s.ok({ type: "delete_elements", ids: [DESIGN_VALUE_RECORDS[1]], policy: "refuse" });
    const text = blockText(s.head);
    expect(rowOf(text, DESIGN_VALUE_RECORDS[1])[1]).toBe(`${DESIGN_VALUE_RECORDS[1]} (not in the model)`);
    expect(text).toContain(`Decision record "${DESIGN_VALUE_RECORDS[1]}" is not in the model`);
  });

  it("reprints after an edit to a window and prints exactly as before after undo", () => {
    const s = new Session(model);
    const before = print(model);
    const beforeText = blockText(model);
    const reaches = sheetDependsOn(model, DESIGN_VALUE_SHEET);
    const window = Object.values(model.elements).find((e) => e.kind === "opening" && Reflect.get(e, "classId") === "arch.window");
    if (!window) throw new Error("The Showcase has no window.");
    // The block reads the whole model: a window far from the sheet still reaches it.
    expect(reaches(window.id, window)).toBe(true);
    const cs = s.ok({ type: "set_element_values", elementIds: [window.id], values: { "architecture.thermal_transmittance": 6 } });
    const afterText = blockText(s.head);
    expect(afterText).not.toBe(beforeText);
    expect(rowOf(afterText, "Triple glazing on every window")[4]).not.toBe(rowOf(beforeText, "Triple glazing on every window")[4]);
    expect(print(s.head)).not.toBe(before);
    s.ok({ type: "undo", revision: cs.revision });
    expect(blockText(s.head)).toBe(beforeText);
    expect(print(s.head)).toBe(before);
  });
});
