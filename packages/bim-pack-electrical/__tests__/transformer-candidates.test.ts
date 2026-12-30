// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, builtinPartType, type ModelState } from "@permitzip/bim-kernel";
import { CONNECTED_LOAD_ONLY, ELECTRICAL_SCRIPT_READS, ElectricalLoadEngine, transformerCandidates, faultCurrentAt, transformerFaultStep, type TransformerComparison } from "@permitzip/bim-pack-electrical";
import { Building, referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const run = (model: ModelState, input: object): unknown => ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.transformer_candidates")?.run(model, { nec_edition: "2023", ...input });
const compare = (model: ModelState, input: object = {}) => run(model, { panel: "L1", ...input }) as TransformerComparison;
const refusal = (model: ModelState, input: object = {}) => (run(model, { panel: "L1", ...input }) as { refused?: string }).refused;
const K45 = "builtin:transformer-45kva@1", K112 = "builtin:transformer-112_5kva@1", SQD45 = "builtin:transformer-45kva-square-d-exn45t3h@1";

/** L1 (208Y/120 V) takes one 48 kVA 3-phase unit: 60 kVA of demand with 25% added for the largest motor. */
function board(loadVa = 48_000): Building {
  const b = referenceDistribution();
  b.place("heat", "mech3", { voltage: 208, load_va: loadVa }, "UH-1");
  b.ok({ type: "create_service_link", linkId: "c-heat", sourceId: "l1", positions: [1, 3, 5], members: [{ elementId: "heat" }] });
  return b;
}

describe("a catalogue transformer's own %Z (#229)", () => {
  const sqd = builtinPartType(SQD45);
  if (!sqd) throw new Error("Missing the 45 kVA catalogue transformer");
  /** MDP with 22 kA entered, a catalogue 45 kVA transformer, then a 208 V board. */
  const service = (values: Record<string, number> = {}) => {
    const b = referenceDistribution();
    b.ok({ type: "place_part", partId: "tx", typeId: SQD45, partType: sqd.definition, levelId: "lvl-1", position: { x: 90_000, y: 0 }, mark: "TX", values });
    b.place("mdp2", "switchboard", { panel_name: "MDP2", available_fault_current: 22_000 });
    b.place("l2", "panel208", { panel_name: "L2" });
    b.ok({ type: "create_service_link", linkId: "f-tx", sourceId: "mdp2", positions: [2, 4, 6], members: [{ elementId: "tx", connector: "primary" }] });
    b.ok({ type: "create_service_link", linkId: "f-l2", sourceId: "tx", members: [{ elementId: "l2" }] });
    return faultCurrentAt(b.head.elements, "l2");
  };
  const at = (impedancePct: number) => transformerFaultStep(22_000, { kva: 45, primaryV: 480, secondaryV: 208, impedancePct, phases: 3 }).availableA;

  it("is read when none is entered, and says where it came from", () => {
    const node = service();
    expect(node?.availableA).toBeCloseTo(at(4.1), 6);
    expect(node?.trail.join(" ")).toContain("4.1% Z (from the product data; the nameplate governs)");
  });

  it("does not substitute product data for a nonpositive nameplate figure", () => {
    const node = service({ impedance_pct: 0 });
    expect(node?.availableA).toBeNull();
    expect(node?.reason).toContain("impedance");
  });

  it("gives way to the nameplate figure entered for it", () => {
    const node = service({ impedance_pct: 5.2 });
    expect(node?.availableA).toBeCloseTo(at(5.2), 6);
    expect(node?.trail.join(" ")).not.toContain("product data");
  });
});

describe("electrical.transformer_candidates", () => {
  it("compares each candidate with the board's demand, smallest first, and picks none", () => {
    const out = compare(board().head, { type_ids: [K112, SQD45, K45], source: "MDP" });
    expect(out).toMatchObject({ for: "L1", source: "MDP", basis: { demandVa: 60_000, system: "208/120 V 3-phase 4-wire" } });
    expect(out.candidates.map((c) => [c.kva, c.result, c.loadingPercent])).toEqual([[45, "differs", 133.3], [45, "differs", 133.3], [112.5, "matches", 53.3]]);
    expect(out.candidates[0]?.reasons).toContain("L1 needs 60 kVA, over its 45 kVA.");
    // 112,500 VA ÷ (√3 × 480 V) and ÷ (√3 × 208 V).
    expect(out.candidates[2]?.fullLoadA).toEqual({ primary: 135.3, secondary: 312.3 });
    expect(out.unresolved[0]).toMatch(/overcurrent protection: not sized/);
    expect(JSON.stringify(out)).not.toMatch(/recommend|breakerA/);
  });

  it("fits at exactly the nameplate and not a volt-ampere over", () => {
    expect(compare(board(36_000).head, { type_ids: [K45] }).candidates[0]).toMatchObject({ result: "matches", loadingPercent: 100 });
    expect(compare(board(36_003).head, { type_ids: [K45] }).candidates[0]?.checks.load).toBe("differs");
  });

  it("shows an overload smaller than half a VA without rounding it back to the rating", () => {
    const out = compare(board(36_000.2).head, { type_ids: [K45] });
    expect(out.basis.demandVa).toBeCloseTo(45_000.25, 6);
    expect(out.candidates[0]).toMatchObject({ result: "differs", checks: { load: "differs" } });
    expect(out.candidates[0]?.loadingPercent).toBeGreaterThan(100);
    expect(out.candidates[0]?.reasons.join(" ")).not.toContain("needs 45 kVA");
  });

  it("does not revive a deleted type, including a model copy of a library type", () => {
    const m = board().head;
    const type = m.elements["type-transformer"];
    if (type?.kind !== "part_type") throw new Error("Missing the transformer type");
    for (const id of ["retired", K45]) {
      const retired = { ...type, id: asElementId(id), deleted: true };
      const model = { ...m, elements: { ...m.elements, [id]: retired } };
      expect(refusal(model, { type_ids: [id] })).toContain(id);
      expect(compare(model).candidates.map((c) => c.typeId)).toEqual(["type-transformer"]);
    }
  });

  it("rejects a stale report, a deleted board or a retired source at the native comparison boundary", () => {
    const m = board().head;
    const report = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY).report(m, "l1");
    if (!report) throw new Error("Missing the L1 report");
    expect(transformerCandidates(m, "l1", report, { typeIds: [K45] })).toHaveProperty("candidates");
    expect(transformerCandidates(m, "h1", report)).toHaveProperty("refused");
    expect(transformerCandidates(m, "l1", { ...report, system: "480 V" })).toHaveProperty("refused");
    expect(transformerCandidates(m, "l1", { ...report, rules: { ...report.rules, unavailableReason: "Profile rejected" } })).toEqual({ refused: "Profile rejected" });
    for (const id of ["l1", "type-panel208", "mdp"]) {
      const retired = { ...m.elements[id]!, deleted: true };
      const model = { elements: { ...m.elements, [id]: retired } };
      expect(transformerCandidates(model, "l1", report, { sourceId: "mdp" })).toHaveProperty("refused");
    }
  });

  it("leaves nonpositive kVA unknown without calculating a fault", () => {
    const m = board().head;
    const type = m.elements["type-transformer"];
    if (type?.kind !== "part_type") throw new Error("Missing the transformer type");
    for (const kva of [0, -1]) {
      const candidate = { ...type, id: asElementId("bad"), definition: { ...type.definition, typeValues: { ...type.definition.typeValues, kva, impedance_percent: 4 } } };
      const out = compare({ ...m, elements: { ...m.elements, bad: candidate } }, { type_ids: ["bad"], source: "MDP" });
      expect(out.candidates[0]).toMatchObject({ kva: null, result: "not_known", loadingPercent: null, fullLoadA: null, secondaryFaultA: null });
    }
  });

  it("works out the secondary fault only from a %Z and an available fault current that are given", () => {
    const b = board();
    b.ok({ type: "set_parameters", id: "mdp", scope: "instance", values: { available_fault_current: 22_000 } });
    const [sqd, generic] = [SQD45, K45].map((id) => compare(b.head, { type_ids: [id], source: "MDP" }).candidates[0]);
    expect(sqd).toMatchObject({ impedancePercent: 4.1, secondaryFaultA: Math.round(transformerFaultStep(22_000, { kva: 45, primaryV: 480, secondaryV: 208, impedancePct: 4.1, phases: 3 }).availableA) });
    expect(generic).toMatchObject({ impedancePercent: null, secondaryFaultA: null });
    expect(generic?.reasons.join(" ")).toMatch(/%Z\) isn't given/);
    expect(compare(b.head, { type_ids: [SQD45] }).candidates[0]).toMatchObject({ secondaryFaultA: null, checks: { primary: "not_known" } });
  });

  it("finds the wrong voltage and the wrong phases", () => {
    // H1 is 480Y/277 V, so a 208Y/120 V secondary can't feed it, and the 208 V board can't feed a 480 V primary.
    const b = board();
    b.place("rtu", "mech3", { voltage: 480, load_va: 9_000 }, "RTU-9");
    b.ok({ type: "create_service_link", linkId: "c-rtu", sourceId: "h1", positions: [1, 3, 5], members: [{ elementId: "rtu" }] });
    const wrong = compare(b.head, { panel: "H1", source: "L1", type_ids: [K45] }).candidates[0];
    expect(wrong).toMatchObject({ result: "differs", checks: { secondary: "differs", primary: "differs", load: "matches" }, secondaryFaultA: null });
    expect(wrong?.reasons).toEqual(expect.arrayContaining(["Its secondary is 208 V, and 480 V is needed.", "L1 is 208 V, and 480 V is needed for its primary."]));

    const single = b.head.elements["type-transformer"];
    if (single?.kind !== "part_type") throw new Error("Missing the transformer type");
    const typeValues = { ...single.definition.typeValues, phases: 1, secondary_phases: 1 };
    const model: ModelState = { ...b.head, elements: { ...b.head.elements, [single.id]: { ...single, definition: { ...single.definition, typeValues } } } };
    const one = compare(model, { type_ids: ["type-transformer"] }).candidates[0];
    expect(one?.checks.secondary).toBe("differs");
    expect(one?.reasons[0]).toMatch(/1-phase, and 3-phase is needed/);
  });

  it("reads the model's transformer types when none are named, and follows a revised rating", () => {
    const b = board();
    expect(compare(b.head).candidates.map((c) => [c.typeId, c.kva, c.result])).toEqual([["type-transformer", 75, "matches"]]);
    b.ok({ type: "set_parameters", id: "type-transformer", scope: "type", values: { kva: 50 } });
    expect(compare(b.head).candidates[0]).toMatchObject({ kva: 50, result: "differs", loadingPercent: 120 });
  });

  it("compares a transformer already placed by what it supplies", () => {
    expect(compare(board().head, { panel: "T1", type_ids: [K112] })).toMatchObject({ for: "T1", basis: { demandVa: 60_000, system: "208/120 V 3-phase 4-wire" }, candidates: [{ result: "matches" }] });
  });

  it("refuses rather than compare against a load that isn't all there", () => {
    expect(refusal(referenceDistribution().head)).toMatch(/incomplete loads/);
    expect(refusal(board(0).head)).toMatch(/no load to compare/);
    const b = board();
    b.place("unknown", "receptacle", { voltage: 120 }, "X-2");
    b.ok({ type: "create_service_link", linkId: "c-x2", sourceId: "l1", positions: [7], members: [{ elementId: "unknown" }] });
    expect(refusal(b.head)).toMatch(/incomplete loads/);
  });

  it("refuses in plain words", () => {
    const m = board().head;
    expect(refusal(m, { type_ids: ["nope"] })).toBe("nope isn't a part type in this model or the library.");
    expect(refusal(m, { type_ids: [] })).toMatch(/at least one transformer type/);
    expect(refusal(m, { source: "L1" })).toMatch(/can't be both/);
    expect(refusal(m, { source: "Z9" })).toMatch(/No panel "Z9"/);
    expect(refusal(m, { breaker: 100 })).toMatch(/don't fit/);
    expect((ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.transformer_candidates")?.run(m, { panel: "L1" }) as { refused: string }).refused).toMatch(/NEC edition/);
    expect(compare(m, { type_ids: ["type-panel208"] }).candidates[0]).toMatchObject({ result: "not_known", reasons: [expect.stringMatching(/doesn't read as a transformer/)] });
  });
});

it("does not compare a partial load inventory as complete", () => {
  const read = ELECTRICAL_SCRIPT_READS.find(r => r.id === "electrical.transformer_candidates");
  const model = board().head, spec = { panel: "L1", nec_edition: "2023", type_ids: [K45] };
  expect(read?.run(model, spec, { complete: false, holdsAll: kind => kind !== "load_point" })).toMatchObject({ refused: expect.stringMatching(/load_point/) });
  expect(read?.run(model, spec, { complete: false, holdsAll: () => true })).toMatchObject({ basis: { demandVa: 60_000 } });
});

it("requires an exact id for either of two identically named boards", () => {
  const model = board().head, panel = model.elements.l1, source = model.elements.mdp;
  if (panel?.kind !== "part" || source?.kind !== "part") throw new Error("Missing distribution equipment");
  const duplicate: ModelState = { ...model, elements: {
    ...model.elements,
    spare: { ...panel, id: asElementId("spare") },
    incoming: { ...source, id: asElementId("incoming") },
  } };
  expect(refusal(duplicate)).toMatch(/More than one.*L1/);
  expect(refusal(duplicate, { panel: "l1", source: "MDP" })).toMatch(/More than one.*MDP/);
  expect(compare(duplicate, { panel: "l1", source: "mdp" }).basis.demandVa).toBe(60_000);
});
