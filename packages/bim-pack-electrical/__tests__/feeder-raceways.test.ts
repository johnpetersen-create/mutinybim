/** @jest-environment node */
import { asElementId, canonicalJson, renderFieldBlock, resolveField, withUpgradePolicy, type ConduitType, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, activeLintRules } from "@permitzip/bim-lint";
import { feederTypeByMark, feederTypeRows } from "../src/fields/feeder-types";
import { feederTypeField } from "../src/fields/electrical-resolver";
import type { FeederTypeEntry } from "../src/catalog";
import { referenceDistribution, type Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const RULE = "feeder-raceway";
const F225: FeederTypeEntry = {
  type: "feeder_type", mark: "F225", ratingA: 225, poles: 3, description: "",
  conductors: { sets: 1, phaseSize: "4/0", groundSize: "4", material: "cu" }, insulation: "THHN",
  conduit: { type: "EMT", tradeSize: "2" }, conduitBelowGrade: null,
};

function site(over: Partial<FeederTypeEntry> = {}) {
  const b = referenceDistribution();
  b.ok({ type: "save_catalog_entry", entry: { ...F225, ...over } });
  return b;
}

function run(b: Building, inches: number, conduitType: ConduitType = "emt") {
  const prefix = "race-" + b.head.revision;
  const change = withUpgradePolicy(() => true, () => b.ok({
    type: "route_run", idPrefix: prefix, levelId: "lvl-1", domain: "conduit",
    size: { shape: "conduit", tradeSizeMm: inches * 25.4, conduitType },
    system: { id: "power-" + prefix, kind: "power", name: prefix }, elevationMm: 2800,
    points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }],
  }));
  const segment = change.elements.find((el) => el.kind === "run_segment");
  if (!segment) throw Error("Missing test segment");
  return segment.id;
}

/** Simulate stored realizations without requiring a newer peer's link editing command. */
function storedLink(b: Building, id: string, patch: Partial<ServiceLink>) {
  const link = b.el(id);
  if (link.kind !== "service_link") throw Error("Missing test link");
  b.head = { ...b.head, elements: { ...b.head.elements, [id]: { ...link, ...patch } } };
}

function check(model: ModelState, minimumTradeSizeIn?: number, only?: string) {
  const engine = new LintEngine(activeLintRules().filter((r) => r.id === RULE));
  engine.build(model, []);
  const config = minimumTradeSizeIn === undefined ? DEFAULT_LINT_CONFIG
    : { ...DEFAULT_LINT_CONFIG, rule_overrides: { [RULE]: { params: { minimumTradeSizeIn } } } };
  return engine.check({ config, ...(only ? { ids: [only] } : {}) });
}

describe("project feeder raceway coordination", () => {
  it("keeps a two-inch project threshold across reload and returns to opt-in on clear", () => {
    const b = site();
    const missing = () => check(JSON.parse(canonicalJson(b.head)) as ModelState)
      .some((f) => f.elementIds.includes("f-h1") && f.message.includes("No raceway linked"));
    const save = (minimumTradeSizeIn?: number) => withUpgradePolicy(() => true, () => b.ok({
      type: "save_catalog_entry",
      entry: {
        type: "lint_settings", name: "Project",
        rules: minimumTradeSizeIn === undefined ? {} : { [RULE]: { params: { minimumTradeSizeIn } } },
      },
    }));
    expect(missing()).toBe(false);
    save(2);
    expect(missing()).toBe(true);
    save(2.5);
    expect(missing()).toBe(false);
    save(2);
    expect(missing()).toBe(true);
    save();
    expect(missing()).toBe(false);
  });

  it.each(["1-1/2", "1½", "1.5", "2", "2-1/2", "2½", '2.5"'])("uses the inclusive nominal boundary for %s in", (tradeSize) => {
    const b = site({ conduit: { tradeSize, type: "EMT" } });
    const missing = (minimum?: number) => check(b.head, minimum).some((f) => f.elementIds.includes("f-h1") && f.message.includes("No raceway linked"));
    expect(missing()).toBe(false);
    expect(missing(0)).toBe(false);
    expect(missing(2)).toBe(tradeSize.startsWith("2"));
    expect(missing(1.5)).toBe(true);
    expect(missing(3)).toBe(false);
  });

  it("counts only active feeder marks in the schedule, type edit preview and linked fields", () => {
    const b = site();
    storedLink(b, "f-t1", { design: { electrical: { feederType: "F225" } } });
    const linked = b.head.elements;
    expect(feederTypeByMark(linked, "F225")?.feederIds).toEqual(["f-h1", "f-t1"]);
    expect(feederTypeByMark(linked, "F100T")).toBeNull();
    expect(feederTypeField(linked, "F225", "feeders").value).toBe(2);
    expect(resolveField(linked, "t1", "supply.feeder_type").text).toBe("F225");
    expect(resolveField(linked, "f-t1", "feeder_type").text).toBe("F225");
    expect(resolveField(linked, "f-t1", "type.conduit").text).toBe("2 in EMT");
    storedLink(b, "f-t1", { design: { electrical: {} } });
    expect(feederTypeField(b.head.elements, "F225", "feeders").value).toBe(1);
    expect(feederTypeByMark(b.head.elements, "F100T")).toBeNull();
    storedLink(b, "f-t1", { design: { electrical: { feederType: "Custom", conductors: F225.conductors } } });
    expect(feederTypeByMark(b.head.elements, "Custom")?.conductors).toEqual(F225.conductors);
    storedLink(b, "f-t1", { adapter: "other" });
    expect(feederTypeByMark(b.head.elements, "Custom")).toBeNull();
  });

  it("ignores a malformed mark without reviving the legacy catalog dependency", () => {
    const b = site();
    const electrical = { feederType: 225, ratingA: 200, extension: "keep" };
    withUpgradePolicy(() => true, () => b.ok({ type: "edit_service_link", linkId: "f-h1", design: { electrical } }));
    const deps = renderFieldBlock(b.head, { subjectId: asElementId("mdp"), template: "{name}" }).dependsOn;
    expect(deps).toContain("f-h1");
    expect(deps).toContain("etype:feeder:F100T");
    expect(deps).not.toContain("etype:feeder:F225");
    expect(resolveField(b.head.elements, "f-h1", "type.conduit").text).toBe("");
    expect(resolveField(b.head.elements, "h1", "supply.feeder_type").text).toBe("");
    expect(resolveField(b.head.elements, "h1", "supply.breaker_a").value).toBe(200);
    expect(check(b.head, 2).find((f) => f.elementIds.includes("f-h1"))?.message).toContain("Cannot verify");
    expect(b.el("f-h1")).toMatchObject({ electrical: { feederType: "F225" }, design: { electrical } });
  });

  it("uses the catalog spelling for a mixed-case active type and collects its dependency", () => {
    const b = site();
    storedLink(b, "f-t1", { design: { electrical: { feederType: " f225 " } } });
    const rows = feederTypeRows(b.head.elements);
    expect(rows.map((r) => [r.mark, r.feederIds])).toEqual([["F225", ["f-h1", "f-t1"]]]);
    expect(resolveField(b.head.elements, "f-t1", "type.conduit").text).toBe("2 in EMT");
    const deps = renderFieldBlock(b.head, { subjectId: asElementId("mdp"), template: "{name}" }).dependsOn;
    expect(deps).toContain("etype:feeder:F225");
    expect(deps).not.toContain("etype:feeder:F100T");
    expect(check(b.head, 2).find((f) => f.elementIds.includes("f-t1"))?.message).toContain("No raceway linked");
  });

  it("uses explicit IDs even with identical marks and geometry, and checks every shared segment", () => {
    const b = site();
    const good = run(b, 2);
    const small = run(b, 1.5);
    const rmc = run(b, 2, "rmc");
    storedLink(b, "f-t1", { electrical: { feederType: "F225" } });
    storedLink(b, "f-h1", { realizedBy: [good] });
    const first = check(b.head, 2);
    expect(first.filter((f) => f.elementIds.includes("f-h1"))).toEqual([]);
    expect(first.find((f) => f.elementIds.includes("f-t1"))?.message).toContain("No raceway linked");
    storedLink(b, "f-h1", { realizedBy: [good, small, rmc] });
    storedLink(b, "f-t1", { realizedBy: [small] });
    const issues = check(b.head);
    expect(issues.map((f) => f.elementIds)).toEqual(expect.arrayContaining([["f-h1", small], ["f-h1", rmc], ["f-t1", small]]));
    expect(issues).toHaveLength(3);
    expect(issues.find((f) => f.elementIds.includes(rmc))?.message).toMatch(/MDP-1,3,5.*Conflict.*2 in RMC.*2 in EMT/);
    expect(issues.find((f) => f.elementIds.includes(small))?.message).toMatch(/1.5 in EMT/);
    expect(check(b.head, undefined, rmc)).toEqual(issues);
  });

  it("rechecks catalog changes by ID, survives a saved model and follows undo", () => {
    const b = site();
    const id = run(b, 2);
    storedLink(b, "f-h1", { realizedBy: [id] });
    expect(check(b.head)).toEqual([]);
    const change = b.ok({ type: "save_catalog_entry", entry: { ...F225, conduit: { type: "emt", tradeSize: "2-1/2" } } });
    const mismatch = check(b.head, undefined, "etype:feeder:F225");
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]?.message).toMatch(/Conflict.*2-1\/2/);
    expect(check(JSON.parse(canonicalJson(b.head)) as ModelState)).toEqual(mismatch);
    b.ok({ type: "undo", revision: change.revision });
    expect(check(b.head)).toEqual([]);
  });

  it("keeps unclear grade, parallel mapping, PVC schedule and missing references unresolved", () => {
    const b = site({ conduitBelowGrade: { type: "pvc40", tradeSize: "2" } });
    const pvc = run(b, 2, "pvc");
    const emt = run(b, 2);
    const small = run(b, 1.5);
    storedLink(b, "f-h1", {
      electrical: { feederType: "F225", conductors: { ...F225.conductors, sets: 2 } },
      realizedBy: [pvc, emt, small, asElementId("gone")],
    });
    const results = check(b.head);
    expect(results.find((f) => f.elementIds.includes(pvc))?.message).toMatch(/Cannot verify above\/below grade, 2 parallel sets, PVC schedule/);
    expect(results.find((f) => f.elementIds.includes(emt))?.message).toMatch(/Cannot verify above\/below grade, 2 parallel sets/);
    expect(results.find((f) => f.elementIds.includes(small))?.message).toContain("Conflict");
    expect(results.some((f) => f.message.includes("gone. Cannot verify"))).toBe(true);
  });

  it("uses each segment's declared grade and PVC schedule, with no inference from elevation", () => {
    const b = site({ conduit: { type: "RMC", tradeSize: "2" }, conduitBelowGrade: { type: "pvc40", tradeSize: "2" } });
    const rmc = run(b, 2, "rmc");
    const pvc = run(b, 2, "pvc");
    withUpgradePolicy(() => true, () => {
      b.ok({ type: "edit_service_link", linkId: "f-h1", realizedBy: [rmc, pvc] });
      const declare = (id: string, values: Record<string, string | null>) =>
        b.ok({ type: "set_element_values", elementIds: [id], values });
      expect(check(b.head).map(f => f.message)).toEqual(expect.arrayContaining([
        expect.stringContaining("Cannot verify above/below grade."),
        expect.stringContaining("Cannot verify above/below grade, PVC schedule."),
      ]));
      declare(rmc, { "electrical.raceway_grade": "above" });
      declare(pvc, { "electrical.raceway_grade": "below" });
      expect(check(b.head)).toEqual([expect.objectContaining({
        elementIds: ["f-h1", pvc], message: expect.stringContaining("Cannot verify PVC schedule."),
      })]);
      declare(pvc, { "electrical.pvc_schedule": "40" });
      expect(check(b.head)).toEqual([]);
      expect(check(JSON.parse(canonicalJson(b.head)) as ModelState)).toEqual([]);

      const wrong = declare(pvc, { "electrical.pvc_schedule": "80" });
      expect(check(b.head, undefined, pvc)[0]?.message).toMatch(/Conflict.*PVC Sch 80.*PVC Sch 40/);
      b.ok({ type: "undo", revision: wrong.revision });
      expect(check(b.head)).toEqual([]);
      declare(rmc, { "electrical.raceway_grade": "below" });
      expect(check(b.head)[0]?.message).toMatch(/Conflict.*RMC.*below/);
      declare(pvc, { "electrical.raceway_grade": null });
      expect(check(b.head).find(f => f.elementIds.includes(pvc))?.message).toContain("Cannot verify above/below grade.");
    });
  });

  it("keeps parallel sets unresolved and flags stale or unreadable segment declarations", () => {
    const b = site({ conductors: { ...F225.conductors, sets: 2 }, conduitBelowGrade: { type: "pvc80", tradeSize: "2" } });
    const id = run(b, 2);
    storedLink(b, "f-h1", { realizedBy: [id] });
    const segment = b.el(id);
    if (segment.kind !== "run_segment") throw Error("Missing test segment");
    const storedValues = (values: Record<string, string>) => {
      b.head = { ...b.head, elements: { ...b.head.elements, [id]: { ...segment, values } } };
      return check(b.head)[0]?.message;
    };
    expect(storedValues({ "electrical.raceway_grade": "above" })).toContain("Cannot verify 2 parallel sets.");
    expect(storedValues({ "electrical.raceway_grade": "above", "electrical.pvc_schedule": "40" })).toMatch(/Conflict.*PVC.*EMT/);
    expect(storedValues({ "electrical.raceway_grade": "inside" })).toContain("Cannot verify");
    expect(storedValues({ "electrical.raceway_grade": "above", "electrical.pvc_schedule": "future" })).toContain("Cannot verify");
  });

  it("never guesses a size, product, missing specification or a threshold that depends on grade", () => {
    const b = site({ conduit: { type: "custom", tradeSize: "2spec" } });
    expect(check(b.head, 2).filter((f) => f.message.includes("Cannot verify"))).toHaveLength(3);
    storedLink(b, "f-h1", { realizedBy: [run(b, 2)] });
    expect(check(b.head)[0]?.message).toContain("Cannot verify");
    const mixed = site({ conduitBelowGrade: { type: "pvc80", tradeSize: "1-1/2" } });
    expect(check(mixed.head, 2).find((f) => f.elementIds.includes("f-h1"))?.message).toContain("Cannot verify");
  });
});
