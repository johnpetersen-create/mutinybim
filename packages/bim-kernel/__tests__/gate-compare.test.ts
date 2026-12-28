/**
 * @jest-environment node
 *
 * #2261 (later step 2): two stored gates compared by record id. The design
 * record frozen at construction documents, a wall built longer than drawn,
 * then the as-built frozen on its own copy: the lines show the change, and a
 * live gate comparison block prints them. A missing gate, a record that isn't
 * a gate, the same gate twice and a gate changed after it was frozen are
 * refused in words.
 */
import type { CostRate, CostSourceDef } from "../src";
import { GATE_COMPARISON_SHEET, gateComparisonInputFromOptions, gateComparisonSheetSpec } from "../src/calc-sheets";
import { calcSheetTemplate } from "../src/calc-sheets/point";
import { PackSet, withPackSet } from "../src/packs";
import { compareGateRecords, gateSummaries } from "../src/lifecycle/gate-compare";
import type { GateElement } from "../src/lifecycle/records";
import { floor } from "./g7-fixtures";
import { KS, lifecycle, wall, withElements } from "./g11-fixtures";

const CODE = { system: "firm:cost_codes", code: "TEST-0100" };
const rate: CostRate = { classification: CODE, unitRate: { minor: 15_000, currency: "USD" }, measure: "qto.length", per: "m", provenance: { ownedBy: { party: "owner-dev" }, source: "owner test rates", date: "2026-10-01" } };
const OWNER: CostSourceDef = { id: "book.owner", party: { kind: "developer", id: "owner-dev", label: "Owner" }, basis: "estimate", currency: "USD", effectiveDate: "2026-10-01", visibility: { kind: "party_only" }, rates: () => [rate] };
const SET = PackSet.create([]);

function designAndAsBuilt() {
  let m = floor("gate-compare");
  m = withElements(m, Object.values(m.elements).filter((e) => e.kind === "wall").map((w) => ({ ...w, classification: [CODE] })));
  m = withPackSet(SET, () => lifecycle(m, { type: "freeze_stage", gateId: "gate-cd", stageId: "construction_documents", label: "Design record", frozenBy: KS, frozenAt: "2026-11-02T15:00:00Z" }));
  // Built 4 m longer than drawn, and surveyed.
  m = withElements(m, [wall("W-40", 0, 6000, 4000, 6000, { classification: [CODE], provenance: { basis: { maturity: "measured", source: { kind: "survey", ref: "As-built survey" } } } })]);
  m = withPackSet(SET, () => lifecycle(m, { type: "freeze_stage", gateId: "gate-ab", stageId: "occupancy", lineageId: "as-built", label: "As built", frozenBy: KS, frozenAt: "2026-12-01T15:00:00Z" }));
  return m;
}

describe("#2261 gates compared by record id", () => {
  it("lists the model's gates, oldest first, each intact", () => {
    const m = designAndAsBuilt();
    const gates = gateSummaries(m.elements);
    expect(gates.map((g) => [g.id, g.stageId, g.label, g.lineageId, g.frozenBy, g.intact])).toEqual([
      ["gate-cd", "construction_documents", "Design record", "main", "K. Example", true],
      ["gate-ab", "occupancy", "As built", "as-built", "K. Example", true],
    ]);
    expect(gates[0]!.quantityLines).toBeGreaterThan(0);
  });

  it("compares the design record with the as-built, and prices both with the reader's own list", () => {
    const m = designAndAsBuilt();
    const cmp = withPackSet(SET, () => compareGateRecords(m.elements, "gate-cd", "gate-ab", { sourceId: "book.owner", reader: "owner-dev", extra: [OWNER] }, SET));
    if ("refused" in cmp) throw new Error(cmp.refused);
    expect(cmp.from).toMatchObject({ id: "gate-cd", label: "Design record", lineageId: "main" });
    expect(cmp.to).toMatchObject({ id: "gate-ab", label: "As built", lineageId: "as-built" });
    expect(cmp.sameLineage).toBe(false);
    const length = cmp.lines.find((l) => l.group === "code:firm:cost_codes:TEST-0100" && l.measure === "qto.length");
    expect(length).toMatchObject({ before: 28, after: 32, delta: 4 });
    expect(cmp.cost).toContainEqual({ basis: "measured", currency: "USD", before: null, after: 60_000 });
  });

  it("refuses a missing gate, a record that isn't a gate, the same gate twice and a changed gate", () => {
    const m = designAndAsBuilt();
    const refused = (from: string, to: string, elements = m.elements) => {
      const out = withPackSet(SET, () => compareGateRecords(elements, from, to, undefined, SET));
      return "refused" in out ? out.refused : null;
    };
    expect(refused("gate-cd", "gate-x")).toBe("Not compared: there is no gate gate-x in this model");
    expect(refused("gate-cd", "L1")).toBe("Not compared: L1 is a level record, not a gate");
    expect(refused("gate-cd", "gate-cd")).toBe("Name two different gates; both are gate-cd");
    expect(refused("a", "b", floor("no-gates").elements)).toBe("Not compared: there is no gate a in this model");
    const g = m.elements["gate-ab"] as unknown as GateElement;
    const tampered = { ...m.elements, "gate-ab": { ...g, gate: { ...g.gate, label: "Edited after" } } } as unknown as typeof m.elements;
    expect(gateSummaries(tampered).find((s) => s.id === "gate-ab")?.intact).toBe(false);
    expect(refused("gate-cd", "gate-ab", tampered)).toBe("Not compared: gate gate-ab no longer matches the digest it was frozen with, so its totals can't be trusted");
  });

  it("only looks up the two named records, even when one is missing or deleted", () => {
    const m = designAndAsBuilt();
    const indexed = new Proxy(m.elements, {
      ownKeys() { throw new Error("Unexpected model scan"); },
    });
    expect(compareGateRecords(indexed, "gate-cd", "gate-ab", undefined, SET)).toHaveProperty("lines");
    for (const id of ["missing", "__proto__", "toString"]) {
      expect(compareGateRecords(indexed, "gate-cd", id)).toHaveProperty("refused");
    }
    const el = m.elements["gate-ab"]!;
    const deleted = { ...m.elements, [el.id]: { ...el, deleted: true } };
    expect(compareGateRecords(deleted, "gate-cd", "gate-ab")).toHaveProperty("refused");
    expect(gateSummaries(deleted).map(g => g.id)).toEqual(["gate-cd"]);
  });

  it("orders equal revisions by instant and id and falls back to the subject for damaged display names", () => {
    const m = designAndAsBuilt();
    const g = m.elements["gate-cd"] as unknown as GateElement;
    const record = (id: string, frozenAt: string, displayName: unknown) => ({
      ...g, id, gate: { ...g.gate, frozenAt, frozenBy: { ...g.gate.frozenBy, displayName } },
    });
    const records = {
      a: record("a", "2026-11-02T09:00:00-04:00", null),
      c: record("c", "2026-11-02T10:00:00Z", 42),
      b: record("b", "2026-11-02T12:00:00+02:00", " "),
    } as unknown as typeof m.elements;
    const list = gateSummaries(records);
    expect(list.map(gate => gate.id)).toEqual(["b", "c", "a"]);
    expect(list.every(gate => !gate.intact && gate.frozenBy === g.gate.frozenBy.subject)).toBe(true);
  });

  it("draws a live block of the lines, quantities only, and says why when it can't compare", () => {
    const m = designAndAsBuilt();
    expect(calcSheetTemplate("kernel.gate_comparison")).toBe(GATE_COMPARISON_SHEET);
    const spec = withPackSet(SET, () => gateComparisonSheetSpec(m, { from: "gate-cd", to: "gate-ab" }));
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toBe("Quantities from Design record to As built");
    expect(spec.reads).toEqual(["gate-cd", "gate-ab"]);
    const rows = spec.sections?.[0]?.rows ?? [];
    const lengthRow = rows.find((r) => r[1] === "Length" && r[0] === "TEST-0100");
    expect(lengthRow).toEqual(["TEST-0100", "Length", "92 ft", "105 ft", "+13 ft", "measured +13 ft"]);
    expect(JSON.stringify(spec)).not.toMatch(/USD|\$/);
    const gone = withPackSet(SET, () => gateComparisonSheetSpec(m, { from: "gate-cd", to: "gate-zz" }));
    expect(gone).toEqual({ refused: "Not compared: there is no gate gate-zz in this model" });
    expect(gateComparisonInputFromOptions({ from: "a" })).toEqual({ refused: expect.stringContaining("names the two gates") });
    expect(gateComparisonInputFromOptions({ from: "a", to: "a" })).toEqual({ refused: expect.stringContaining("two different gates") });
  });
});
