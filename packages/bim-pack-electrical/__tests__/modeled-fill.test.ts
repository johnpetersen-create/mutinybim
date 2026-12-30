/** @jest-environment node */
import { necEdition } from "@permitzip/bim-calc";
import { GLOBAL_PARTITION, asElementId, codeOfRecordDecision, withUpgradePolicy, type DeterminationElement, type ModelState, type RunSize } from "@permitzip/bim-kernel";
import { activePackSet, PACK_READ_POINT, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { conduitFill, conduitFillReader, conduitRules, feederTypeSchema, installedConduitFill, type FeederTypeEntry, type FillConductor } from "../src";
import { loadType, referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const nec = necEdition("2023");
const wire = (size: FillConductor["size"], count: number): FillConductor => ({ size, count, insulation: "THHN", role: "phase" });

describe("ordinary NEC Chapter 9 fill on the specified Table 4 row", () => {
  it.each([[1, 53], [2, 31], [3, 40]])("uses the Table 1 limit for %i conductors", (n, pct) => {
    const result = installedConduitFill(nec, "emt", 16, [wire("12", n)]);
    expect(result).toMatchObject({ status: "within_limit", fillPercent: pct, conductors: n });
    if (result.status === "unverified") throw new Error(result.reason);
    expect(result.allowedIn2).toBeCloseTo(n > 2 ? 0.122 : 0.304 * pct / 100, 8);
    expect(result.areaIn2).toBeCloseTo(n * 0.0133, 8);
  });

  it("accepts the printed 40% column exactly and rejects an excess before rounding", () => {
    // Table 5 THHN areas in². 2 × 0.0211 + 0.1855 + 0.5863 = 0.8140.
    const wires = [wire("10", 2), wire("1/0", 1), wire("400", 1)];
    expect(installedConduitFill(nec, "emt", 41, wires)).toMatchObject({ status: "within_limit", allowedIn2: 0.814 });
    expect(installedConduitFill(nec, "emt", 41, [...wires, wire("14", 1)])).toMatchObject({ status: "over_limit" });
    expect(installedConduitFill(nec, "emt", 129, wires).status).toBe("unverified");
    expect(installedConduitFill(nec, "emt", 53, [wire("1250", 1)]).status).toBe("unverified");
    expect(installedConduitFill(nec, "emt", 53, []).status).toBe("unverified");
    expect(installedConduitFill(nec, "emt", 53, [wire("12", 0)]).status).toBe("unverified");
  });

  it("keeps the #499 neutral in both the installed check and minimum sizing", () => {
    const wires = [wire("3/0", 2), { ...wire("3/0", 1), role: "neutral" }, { ...wire("6", 1), role: "EGC" }];
    const sized = conduitFill(nec, "emt", wires);
    expect(sized.areaIn2).toBeCloseTo(0.8544, 8);
    expect(sized.conduit?.tradeSize).toBe("2");
    expect(installedConduitFill(nec, "emt", 35, wires)).toMatchObject({ status: "over_limit", allowedIn2: 0.598 });
    expect(installedConduitFill(nec, "emt", 78, wires)).toMatchObject({ status: "within_limit", conduit: { tradeSize: "3" } });
  });
});

const code: DeterminationElement = {
  id: asElementId("nec"), kind: "determination", version: 1, authoredRev: {}, partition: GLOBAL_PARTITION,
  determination: { subject: { kind: "model" }, key: "code_of_record.electrical", value: "NEC", edition: "2023",
    status: "recorded", reasoning: "Fixture", decidedBy: "Test", confidence: "high", inputs: [] },
};
const conductorSet = (size: string) => ({ sets: 1, material: "cu" as const, phaseSize: size, neutralSize: size, groundSize: size });
const entry: FeederTypeEntry = {
  type: "feeder_type", mark: "LT", ratingA: 20, poles: 1, conductors: conductorSet("10"), insulation: "THHN",
  conduit: { tradeSize: "2", type: "emt" }, conduitBelowGrade: null, description: "Lighting",
};
const half: RunSize = { shape: "conduit", conduitType: "emt", tradeSizeMm: 12.7 };
const id = "raceway-s1";

function fixture(points = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 3000 }], betweenBoxes = false) {
  const b = referenceDistribution();
  b.ok({ type: "save_catalog_entry", entry });
  for (const position of [1, 3]) {
    const elementId = b.place(`device${position}`, "receptacle", { voltage: 120, load_va: 180 });
    b.ok({ type: "create_service_link", sourceId: "l1", linkId: `c${position}`, members: [{ elementId }], positions: [position], electrical: { feederType: "LT" } });
  }
  if (betweenBoxes) {
    const partType = loadType("Junction box", "electrical_equipment", 1);
    partType.connectors = [1, -1].map(dx => ({
      id: dx > 0 ? "right" : "left", label: "Hub", domain: "electrical", systemKind: "power", shape: "none",
      position: [300 * dx, 0, 300], direction: [dx, 0, 0],
    }));
    b.ok({ type: "place_part", partId: "box1", typeId: "box", partType, levelId: "lvl-1", offsetMm: 2200, position: { x: -300, y: 0 } });
    b.ok({ type: "place_part", partId: "box2", typeId: "box", levelId: "lvl-1", offsetMm: 2200, position: { x: 2700, y: 350 } });
  }
  withUpgradePolicy(() => true, () => b.ok({
    type: "route_run", domain: "conduit", levelId: "lvl-1", system: { id: "power", kind: "power", name: "Power" },
    size: half, idPrefix: "raceway", elevationMm: 2500, points,
    ...(betweenBoxes ? {
      from: { kind: "part" as const, partId: "box1", connectorId: "right" },
      to: { kind: "part" as const, partId: "box2", connectorId: "left" },
    } : {}),
  }));
  const first = b.el("c1"), second = b.el("c3"), segment = b.el(id);
  if (first.kind !== "service_link" || second.kind !== "service_link" || segment.kind !== "run_segment") throw new Error("fixture");
  // Read persisted assignment IDs directly so the test also covers pre-command snapshots.
  const c1 = { ...first, realizedBy: [segment.id, segment.id, asElementId("raceway-s2")] };
  const c3 = { ...second, realizedBy: [segment.id] };
  const model: ModelState = { ...b.head, elements: { ...b.head.elements, c1, c3, nec: code } };
  return { model, segment, c1, c3 };
}

describe("fill of a shared physical raceway", () => {
  it("uses FMC area independently of its unknown OD and labels an overload correctly", () => {
    const { model, segment, c3 } = fixture();
    const size = { shape: "conduit", conduitType: "fmc", tradeSizeMm: 12.7 } as const;
    const elements = { ...model.elements, [id]: { ...segment, size } };
    // 6 × 0.0211 = 0.1266 in², between the half-inch EMT and FMC limits.
    expect(conduitFillReader({ elements })(id)).toMatchObject({
      status: "within_limit", conduitType: "fmc", conductors: 6, allowedIn2: 0.127,
      adjustment: { currentCarrying: 4, factor: 0.8 },
    });
    const engine = new LintEngine([...conduitRules]);
    engine.build({ ...model, elements }, []);
    const findings = () => engine.check({ config: DEFAULT_LINT_CONFIG }).filter(f => f.rule === "conduit-fill");
    expect(findings()).toHaveLength(0);
    engine.advance({ ...model, elements: { ...elements, c3: { ...c3, electrical: { feederType: "LT", conductors: conductorSet("8") } } } }, [c3.id]);
    expect(findings()).toMatchObject([{ elementIds: [id], message: expect.stringMatching(/1\/2 in FMC uses .*limit 0.1270/) }]);
    for (const tradeSizeMm of [9.525, 127, 152.4]) {
      expect(conduitFillReader({ elements: { ...elements, [id]: { ...segment, size: { ...size, tradeSizeMm } } } })(id).status).toBe("unverified");
    }
    expect(conduitFillReader({ elements: { ...elements, nec: { ...code, determination: { ...code.determination, edition: "2020" } } } })(id).status).toBe("unverified");
  });

  it("warns for four carrying wires even when all six fit, then clears after reassignment", () => {
    const { model, c3 } = fixture();
    const shared = { ...model, elements: { ...model.elements, c3: { ...c3, electrical: { feederType: "LT", conductors: conductorSet("12") } } } };
    const read = conduitFillReader(shared);
    expect(read(id)).toMatchObject({
      status: "within_limit", conductors: 6,
      adjustment: { status: "screen", currentCarrying: 4, factor: 0.8, cite: { edition: "2023", clause: "Table 310.15(C)(1)" } },
    });
    expect(read("raceway-s2")).toMatchObject({ conductors: 3, adjustment: { currentCarrying: 2, factor: 1 } });
    const engine = new LintEngine([...conduitRules]);
    engine.build(shared, []);
    const warnings = () => engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "conduit-ampacity-adjustment");
    expect(warnings()).toMatchObject([{ elementIds: [id], message: expect.stringMatching(/4 current-carrying.*80%/) }]);
    engine.advance({ ...model, elements: { ...model.elements, c3: { ...c3, realizedBy: [] } } }, [c3.id]);
    expect(warnings()).toHaveLength(0);
  });

  it.each([2, 3] as const)("counts an explicit %iP phase-only branch and its EGC, never a guessed neutral", (poles) => {
    const b = referenceDistribution();
    const wires = { sets: 1, material: "cu" as const, phaseSize: "10", groundSize: "10" };
    const type = { ...entry, poles, conductors: wires, description: "No neutral" };
    b.ok({ type: "save_catalog_entry", entry: type });
    const elementId = b.place("load", poles === 2 ? "equip2" : "mech3", { voltage: poles === 2 ? 208 : 480, load_va: 3000 });
    b.ok({ type: "create_service_link", sourceId: poles === 2 ? "l1" : "h1", linkId: "branch",
      members: [{ elementId }], positions: [1, 3, 5].slice(0, poles), electrical: { feederType: type.mark } });
    b.ok({ type: "route_run", domain: "conduit", levelId: "lvl-1", idPrefix: "raceway", size: half, elevationMm: 2500,
      system: { id: "power", kind: "power", name: "Power" }, points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }] });
    b.ok({ type: "edit_service_link", linkId: "branch", realizedBy: [id] });
    const model = () => ({ ...b.head, elements: { ...b.head.elements, nec: code } });
    const read = () => conduitFillReader(model())(id);
    // Missing evidence stays unknown, even with a suggestive description.
    expect(read()).toMatchObject({ status: "unverified", adjustment: { status: "unverified" } });
    const engine = new LintEngine([...conduitRules]);
    engine.build(model(), []);
    const findings = () => engine.check({ config: DEFAULT_LINT_CONFIG }).filter(f => ["conduit-fill", "conduit-ampacity-adjustment"].includes(f.rule));
    expect(findings()).toMatchObject([{ rule: "conduit-fill" }]);
    const change = b.ok({ type: "save_catalog_entry", entry: { ...type, conductors: { ...wires, neutralCount: 0 } } });
    const result = read();
    expect(result).toMatchObject({ status: "within_limit", conductors: poles + 1, phaseOnlyLinkIds: ["branch"],
      adjustment: { status: "screen", currentCarrying: poles, factor: 1 } });
    if (result.status === "unverified") throw new Error(result.reason);
    // NEC 2023 Ch. 9 Table 5, #10 THHN occupies 0.0211 in² per wire, including the EGC.
    expect(result.areaIn2).toBeCloseTo(poles === 2 ? 0.0633 : 0.0844, 8);
    const segment = b.el(id);
    if (segment.kind !== "run_segment") throw new Error("fixture");
    const fmc = { ...segment, size: { ...half, conduitType: "fmc" as const } };
    expect(conduitFillReader({ elements: { ...model().elements, [id]: fmc } })(id)).toMatchObject({
      status: "within_limit", conduitType: "fmc", allowedIn2: 0.127, phaseOnlyLinkIds: ["branch"],
      conductors: poles + 1, adjustment: { status: "screen", currentCarrying: poles, factor: 1 },
    });
    engine.advance(model(), change.elements.map(e => e.id));
    expect(findings()).toHaveLength(0);
    // A replacement set owns its inventory. Never inherit the type's absence declaration.
    b.ok({ type: "edit_service_link", linkId: "branch", electrical: { conductors: wires } });
    expect(read()).toMatchObject({ status: "unverified", adjustment: { status: "unverified" } });
    b.ok({ type: "edit_service_link", linkId: "branch", electrical: { conductors: conductorSet("10") } });
    expect(read()).toMatchObject({ conductors: poles + 2, adjustment: { status: "neutral_review", unresolvedNeutralLinkIds: ["branch"] } });
  });

  it("rejects conflicting declarations and reviews only the present multipole neutral on a shared span", () => {
    const b = referenceDistribution();
    const wires = { sets: 1, material: "cu" as const, phaseSize: "10", groundSize: "10", neutralCount: 0 as const };
    const type = { ...entry, mark: "F100T", poles: 3 as const, conductors: wires };
    for (const invalid of [{ ...type, poles: 1 }, { ...type, conductors: { ...wires, neutralSize: "10" } }]) {
      expect(feederTypeSchema.safeParse(invalid)).toMatchObject({ success: false });
    }
    b.ok({ type: "save_catalog_entry", entry: feederTypeSchema.parse(type) });
    b.ok({ type: "save_catalog_entry", entry: { ...entry, mark: "F225", poles: 3 } });
    const { segment } = fixture();
    const assigned = (name: string) => {
      const link = b.el(name);
      if (link.kind !== "service_link") throw new Error("fixture");
      return { ...link, realizedBy: [segment.id] };
    };
    const elements = { ...b.head.elements, [id]: segment, nec: code, "f-t1": assigned("f-t1"), "f-h1": assigned("f-h1") };
    expect(conduitFillReader({ elements })(id)).toMatchObject({
      status: "over_limit", conductors: 9, phaseOnlyLinkIds: ["f-t1"], adjustment: {
        status: "neutral_review", unresolvedNeutralLinkIds: ["f-h1"],
        minimumCount: { currentCarrying: 6, factor: 0.8 }, maximumCount: { currentCarrying: 7, factor: 0.7 },
      },
    });
    // Bypass the writer as an older or damaged snapshot could.
    const catalog = b.el("etype:feeder:F100T");
    if (catalog.kind !== "service_catalog") throw new Error("fixture");
    for (const patch of [{ neutralSize: "10" }, { neutralCount: 2 }, { groundSize: "" }]) {
      const corrupt = { ...catalog, entry: { ...type, conductors: { ...wires, ...patch } } };
      const result = conduitFillReader({ elements: { ...elements, [catalog.id]: corrupt } })(id);
      expect(result).toMatchObject({ status: "unverified", adjustment: { status: "unverified" } });
      expect(result).not.toHaveProperty("areaIn2");
    }
  });

  it("keeps multipole neutral duty open without inferring balance or harmonic content", () => {
    const b = referenceDistribution();
    b.ok({ type: "save_catalog_entry", entry: { ...entry, poles: 3 } });
    const { c1, segment } = fixture();
    const feeder = { ...c1, source: { ...c1.source, positions: [1, 3, 5] } };
    const model = { ...b.head, elements: { ...b.head.elements, c1: feeder, [id]: segment, nec: code } };
    expect(conduitFillReader(model)(id)).toMatchObject({
      conductors: 5, adjustment: {
        status: "neutral_review", currentCarrying: null, factor: null, unresolvedNeutralLinkIds: ["c1"],
        minimumCount: { currentCarrying: 3, factor: 1 }, maximumCount: { currentCarrying: 4, factor: 0.8 },
      },
    });
    const engine = new LintEngine([...conduitRules]);
    engine.build(model, []);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toContainEqual(expect.objectContaining({
      rule: "conduit-ampacity-adjustment", message: expect.stringMatching(/neutral.*3.*4/i),
    }));
  });

  it("counts each circuit once per segment, respects link overrides and reevaluates resizes", () => {
    const { model, segment, c3 } = fixture();
    const read = conduitFillReader(model);
    // Two 1P circuits with individual neutrals and grounds. 6 × 0.0211 = 0.1266 in² > 0.122 in².
    const result = read(id);
    expect(result).toMatchObject({ segmentId: id, status: "over_limit", edition: "2023", conductors: 6, allowedIn2: 0.122 });
    if (result.status === "unverified") throw new Error(result.reason);
    expect(result.areaIn2).toBeCloseTo(0.1266, 8);
    expect(result.usedPct).toBeCloseTo(100 * 0.1266 / 0.304, 6);
    expect(result.cite).toHaveLength(3);
    const nec2020 = { ...code, determination: { ...code.determination, edition: "2020" } };
    const earlier = conduitFillReader({ elements: { ...model.elements, nec: nec2020 } })(id);
    if (earlier.status === "unverified") throw new Error(earlier.reason);
    expect(earlier.adjustment).toMatchObject({ currentCarrying: 4, factor: 0.8, cite: { edition: "2020" } });
    expect(earlier.cite.map((c) => c.edition)).toEqual(["2020", "2020", "2020"]);
    expect(read("raceway-s2")).toMatchObject({ status: "within_limit", conductors: 3 });
    const override = { ...c3, electrical: { ...c3.electrical, conductors: conductorSet("12") } };
    const updated = conduitFillReader({ elements: { ...model.elements, c3: override } })(id);
    if (updated.status === "unverified") throw new Error(updated.reason);
    expect(updated.areaIn2).toBeCloseTo(0.1032, 8);
    expect(updated.status).toBe("within_limit");
    // New adapter design overrides legacy electrical data, even on a mixed snapshot.
    const modern = { ...c3, design: { electrical: override.electrical } };
    expect(conduitFillReader({ elements: { ...model.elements, c3: modern } })(id)).toEqual(updated);
    const larger = { ...segment, size: { ...half, tradeSizeMm: 19.05 } };
    expect(conduitFillReader({ elements: { ...model.elements, [id]: larger } })(id)).toMatchObject({ status: "within_limit", allowedIn2: 0.213 });
  });

  it("keeps conflicting conductor units unverified in both the read and lint", () => {
    const { model, c3 } = fixture();
    const withSize = (size: string) => {
      const link = { ...c3, electrical: { feederType: "LT", conductors: conductorSet(size) } };
      return { ...model, elements: { ...model.elements, c3: link } };
    };
    for (const size of ["12 kcmil", "12MCM", "250 AWG"]) {
      const result = conduitFillReader(withSize(size))(id);
      expect(result.status).toBe("unverified");
      expect(result).not.toHaveProperty("areaIn2");
      expect(result.adjustment).toMatchObject({ status: "unverified" });
      expect(result.adjustment).not.toHaveProperty("factor");
    }
    const engine = new LintEngine([...conduitRules]);
    engine.build(withSize("12 kcmil"), []);
    const findings = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "conduit-fill");
    expect(findings).toMatchObject([{ elementIds: [id], message: expect.stringContaining("Fill unverified") }]);
    expect(conduitFillReader(withSize("12 AWG"))(id).status).toBe("within_limit");
    for (const size of ["250 kcmil", "250MCM"]) {
      expect(conduitFillReader(withSize(size))(id).status).toBe("over_limit");
    }
  });

  it("accepts a single code decision and withholds a base-table verdict on amended or inconsistent records", () => {
    const { model } = fixture();
    const nec = { discipline: "electrical", instrument: "NEC", edition: "2023" };
    const recorded = codeOfRecordDecision(nec);
    const using = (patch: Partial<DeterminationElement["determination"]>) => ({
      ...model, elements: { ...model.elements, nec: { ...code, determination: { ...code.determination, ...patch } } },
    });
    // A single assigned circuit ordinarily fits this segment.
    const segmentId = "raceway-s2";
    const read = (patch: Partial<DeterminationElement["determination"]>) => conduitFillReader(using(patch))(segmentId);
    expect(read(recorded)).toMatchObject({ status: "within_limit", edition: "2023" });
    const editorCode = codeOfRecordDecision({ ...nec, instrument: "NFPA 70 (NEC)" });
    expect(read({ ...editorCode, value: "NFPA 70 (NEC) 2023" })).toMatchObject({
      status: "within_limit", edition: "2023", adjustment: { status: "screen", currentCarrying: 2, factor: 1 },
    });
    expect(read({ value: "NFPA 70", edition: "2020" })).toMatchObject({ status: "within_limit", edition: "2020" });
    expect(read({ value: "National Electrical Code 2023" })).toMatchObject({ status: "within_limit", edition: "2023" });
    expect(read({ inputs: [{ key: "source", value: "project record" }] }).status).toBe("within_limit");
    const amended = codeOfRecordDecision({ ...nec, amendment: { id: "local", version: "1" } });
    for (const patch of [
      amended,
      { ...editorCode, value: "NFPA 70 (NEC) 2020" },
      { ...editorCode, value: "NFPA 70 (NEC) 2023 amended" },
      { ...editorCode, value: "NFPA 70 (CEC) 2023" },
      { ...recorded, inputs: [...recorded.inputs, { key: "edition", value: "2020" }] },
      { inputs: [{ key: "amendment", value: "local@1" }] },
      { ...recorded, inputs: codeOfRecordDecision({ ...nec, edition: "2020" }).inputs },
      { ...recorded, inputs: codeOfRecordDecision({ ...nec, instrument: "Other" }).inputs },
      { edition: "2023 with amendments" },
    ]) {
      const result = read(patch);
      expect(result).toMatchObject({ status: "unverified", edition: null });
      expect(result).not.toHaveProperty("allowedIn2");
    }
    const engine = new LintEngine([...conduitRules]);
    engine.build(using(amended), []);
    const findings = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "conduit-fill");
    expect(findings).toContainEqual(expect.objectContaining({ elementIds: [segmentId], message: expect.stringMatching(/amend/i) }));
  });

  it("keeps the short FMC check independent of the EMT bend proof", () => {
    const { model, segment } = fixture();
    const span = { ...segment, links: {}, end: { ...segment.start, x: segment.start.x + 609.6 },
      size: { shape: "conduit", conduitType: "fmc", tradeSizeMm: 12.7 } as const };
    expect(conduitFillReader({ elements: { ...model.elements, [id]: span } })(id)).toMatchObject({
      status: "unverified", reason: "For segments up to 24 inches, check possible nipple exceptions separately.",
    });
  });

  it("screens both short offset legs through real bends with the same assigned sets", () => {
    const { model, c1, c3 } = fixture([{ x: 400, y: 0 }, { x: 400, y: 350 }], true);
    const ids = [id, "raceway-s2", "raceway-s3"].map(asElementId);
    const elements = { ...model.elements, c1: { ...c1, realizedBy: ids }, c3: { ...c3, realizedBy: ids } };
    const offset = { ...model, elements };
    const read = activePackSet().items(PACK_READ_POINT).find(r => r.id === "electrical.conduit_fill")!;
    // Six #10 THHN wires need 0.1266 in². Four carry current. No nipple allowance.
    for (const segmentId of ids) expect(read.run(offset, { segmentId }, WHOLE_MODEL_READ_SCOPE)).toMatchObject({
      segmentId, status: "over_limit", allowedIn2: 0.122, fillPercent: 40,
      adjustment: { status: "screen", currentCarrying: 4, factor: 0.8 },
    });
    const engine = new LintEngine([...conduitRules]);
    engine.build(offset, []);
    const warnings = (changed: readonly string[]) => engine.run({ box: null, changed, documents: [] }, { config: DEFAULT_LINT_CONFIG })
      .filter(f => f.elementIds.includes(id)).map(f => [f.rule, f.message]);
    expect(warnings(["raceway-f2"])).toEqual(expect.arrayContaining([
      ["conduit-fill", expect.stringContaining("0.1266")],
      ["conduit-ampacity-adjustment", expect.stringContaining("80%")],
    ]));
    const bend = model.elements["raceway-f2"];
    if (bend?.kind !== "run_fitting") throw new Error("fixture");
    const broken = { ...offset, elements: { ...elements, [bend.id]: { ...bend, ports: bend.ports.slice(1) } } };
    const affected = engine.withTypedInstances([bend.id], offset, broken);
    engine.advance(broken, [bend.id]);
    expect(warnings(affected)).toEqual([["conduit-fill", expect.stringContaining("unverified")]]);
    const last = model.elements["raceway-s3"];
    if (last?.kind !== "run_segment") throw new Error("fixture");
    for (const changes of [
      { c3 },
      { c3: { ...elements.c3, electrical: { feederType: "LT", conductors: { ...conductorSet("10"), sets: 2 } } } },
      { [last.id]: { ...last, start: { ...last.start, x: last.start.x + 10 } } },
      { [last.id]: { ...last, links: {} } },
      { [last.id]: { ...last, size: { ...half, tradeSizeMm: 19.05 } } },
      { [bend.id]: { ...bend, family: "other" } },
    ]) {
      expect(conduitFillReader({ elements: { ...elements, ...changes } })(id))
        .toMatchObject({ status: "unverified", adjustment: { status: "unverified" } });
    }
  });

  it("does not count bend cutbacks as straight EMT when proving more than 24 inches", () => {
    // A 4 in radius elbow removes 4 in from each 16 in leg. The remaining
    // straights alone cannot prove a length greater than 24 in.
    const check = (mm: number) => {
      const { model, c3 } = fixture([{ x: 0, y: 0 }, { x: mm, y: 0 }, { x: mm, y: mm }]);
      return conduitFillReader({ elements: { ...model.elements, c3: { ...c3, realizedBy: [] } } })(id);
    };
    expect(check(406.4).status).toBe("unverified");
    expect(check(410)).toMatchObject({ status: "within_limit", adjustment: { currentCarrying: 2, factor: 1 } });
  });

  it("checks the same installed straight length from either side of a bend crossing 24 inches", () => {
    // The 620 mm leg alone exceeds 24 in only before the 4 in bend cutback.
    const check = (otherMm: number) => {
      const { model, c3 } = fixture([{ x: 0, y: 0 }, { x: 620, y: 0 }, { x: 620, y: otherMm }]);
      const read = conduitFillReader({ elements: { ...model.elements, c3: { ...c3, realizedBy: [] } } });
      return [read(id).status, read("raceway-s2").status];
    };
    // 620 + 192.8 - 2 × 101.6 = 609.6 mm, exactly 24 inches.
    expect(check(192.8)).toEqual(["unverified", "unverified"]);
    expect(check(193)).toEqual(["within_limit", "within_limit"]);
  });

  it("withholds fill at exactly 24 inches, including after a change of origin", () => {
    const { model, segment } = fixture();
    const check = (origin: number, length: number) => {
      const start = { ...segment.start, x: origin };
      const span = { ...segment, start, end: { ...start, x: origin + length }, links: {} };
      return conduitFillReader({ elements: { ...model.elements, [id]: span } })(id);
    };
    for (const origin of [0, 10_000]) {
      const limit = check(origin, 609.6);
      expect(limit).toMatchObject({ status: "unverified", reason: expect.stringContaining("24 inches") });
      expect(limit).not.toHaveProperty("areaIn2");
      expect(check(origin, 609.601).status).toBe("over_limit");
    }
  });

  it("does not issue a partial number on incomplete inventory, parallel sets, exceptions or missing table rows", () => {
    const { model, segment, c3 } = fixture();
    const check = (changes: ModelState["elements"]) => {
      const result = conduitFillReader({ elements: { ...model.elements, ...changes } })(id);
      expect(result.status).toBe("unverified");
      expect(result).not.toHaveProperty("areaIn2");
      expect(result.adjustment).toMatchObject({ status: "unverified" });
      expect(result.adjustment).not.toHaveProperty("factor");
    };
    check({ c3: { ...c3, electrical: { conductors: conductorSet("12") } } });
    check({ c3: { ...c3, electrical: { feederType: "LT", conductors: { ...conductorSet("12"), sets: 2 } } } });
    check({ c3: { ...c3, electrical: { feederType: "LT", conductors: { sets: 1, phaseSize: "12", material: "cu" } } } });
    check({ c3: { ...c3, design: { electrical: { feederType: "LT", conductors: { ...conductorSet("12"), phaseSize: 12 } } } } });
    check({ c3: { ...c3, source: { ...c3.source, positions: [0] } } });
    check({ c3: { ...c3, source: { ...c3.source, positions: [3, 5] } } });
    check({ [id]: { ...segment, end: { ...segment.start, x: segment.start.x + 500 } } });
    for (const conduitType of ["ser", "seu", "rmc", "pvc", "imc"] as const) {
      check({ [id]: { ...segment, size: { shape: "conduit", conduitType, tradeSizeMm: 25.4 } } });
    }
    for (const patch of [{ status: "draft" }, { status: "superseded" }, { edition: "2017" }, { key: "jurisdiction", value: "VA" }]) {
      check({ nec: { ...code, determination: { ...code.determination, ...patch } } });
    }
    check({ duplicate: { ...code, id: asElementId("duplicate") } });
  });

  it.each(["run_segment", "service_link", "service_catalog", "determination"])("refuses the named lint check and the fill read when %s is incomplete", (missing) => {
    const { model } = fixture();
    const check = conduitRules.find((r) => r.id === "conduit-fill")!;
    const read = activePackSet().items(PACK_READ_POINT).find((r) => r.id === "electrical.conduit_fill")!;
    const scope = { holdsAll: (kind: string) => kind !== missing };
    const issue = check.partialModelReadIssue?.(model, scope);
    expect(issue).toContain(missing);
    expect(conduitRules.find((r) => r.id === "conduit-ampacity-adjustment")?.partialModelReadIssue?.(model, scope)).toEqual(issue);
    expect(read.run(model, { segmentId: id }, scope)).toEqual({ refused: issue });
    expect(check.partialModelReadIssue?.(model, WHOLE_MODEL_READ_SCOPE)).toBeNull();
  });

  it("uses the same verdict for lint and the scoped script read, refusing incomplete coverage", () => {
    const { model, c3 } = fixture();
    const read = activePackSet().items(PACK_READ_POINT).find((r) => r.id === "electrical.conduit_fill")!;
    const request = { segmentId: id };
    expect(read.run(model, request, WHOLE_MODEL_READ_SCOPE)).toEqual(conduitFillReader(model)(id));
    expect(read.run(model, request)).toHaveProperty("refused");
    expect(read.run(model, request, { holdsAll: (kind) => kind !== "service_link" })).toHaveProperty("refused");
    const engine = new LintEngine([...conduitRules]);
    engine.build(model, []);
    const findings = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "conduit-fill");
    expect(findings).toHaveLength(1);
    expect(findings[0]?.elementIds).toEqual([id]);
    expect(findings[0]?.message).toContain("0.1266");
    const single = { ...model, elements: { ...model.elements, c3: { ...c3, realizedBy: [] } } };
    engine.advance(single, [c3.id]);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "conduit-fill")).toHaveLength(0);
  });
});
