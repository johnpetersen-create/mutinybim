/**
 * @jest-environment node
 *
 * Incremental edit scope for structure-against-structure checks (#1226) and
 * building-code scene reads (#1299):
 * - Moving an unrelated MEP part must not re-run `struct.member_clash`,
 *   `struct.bearing_length` or `struct.beam_end_unsupported` on unchanged
 *   structural members in the edit radius.
 * - Moving a structural obstacle (beam or column) must still wake nearby
 *   structural members (for bearing/member-clash deltas) AND nearby MEP runs
 *   (for `clash-hard` deltas) in `lintEdit`.
 */
import { asElementId, asRevision, type Beam, type Column, type MepSystem, type ModelState, type RunSegment } from "@permitzip/bim-kernel/types";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_LINT_CONFIG, lintEdit, LintEngine } from "@permitzip/bim-lint";
import { FT, ROOF, twoBayFrame } from "../../bim-pack-structural/__tests__/two-bay-frame";

installFirstPartyAddOns();

// Check the findings independently of cold-start and shared CI timing.
// The lint benchmark and deadline tests cover the production budget.
const budgetMs = 5_000;

function moveColumn(model: ModelState, id: string, dxMm: number): ModelState {
  const col = model.elements[id] as Column;
  const x = col.position.x + dxMm;
  const p = col.placement;
  const moved: Column = {
    ...col,
    position: { ...col.position, x },
    placement: p?.kind === "line" ? { ...p, start: { ...p.start, x }, end: { ...p.end, x } } : p,
  };
  return { ...model, revision: asRevision(model.revision + 1), elements: { ...model.elements, [id]: moved } };
}

function moveBeam(model: ModelState, id: string, dyMm: number): ModelState {
  const beam = model.elements[id] as Beam;
  const p = beam.placement;
  const moved: Beam = {
    ...beam,
    start: { ...beam.start, y: beam.start.y + dyMm },
    end: { ...beam.end, y: beam.end.y + dyMm },
    placement: p?.kind === "line" ? { ...p, start: { ...p.start, y: p.start.y + dyMm }, end: { ...p.end, y: p.end.y + dyMm } } : p,
  };
  return { ...model, revision: asRevision(model.revision + 1), elements: { ...model.elements, [id]: moved } };
}

describe("c5x structural member checks edit scope (pairsOnly + obstacle wake-up)", () => {
  it("an MEP equipment move skips struct.member_clash and bearing rules on unchanged beams", () => {
    // Move C2A away so B2 has a real unsupported-end finding on a full check.
    const base = moveColumn(twoBayFrame(), "C2A", -10 * FT);
    const engine = new LintEngine();
    engine.build(base, []);
    const structRules = new Set(["struct.member_clash", "struct.bearing_length", "struct.beam_end_unsupported"]);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).some((f) => structRules.has(f.rule) && f.elementIds.includes("B2"))).toBe(true);

    const rtu = base.elements["RTU-1"];
    if (rtu?.kind !== "part") throw new Error("RTU-1 missing");
    const after: ModelState = {
      ...base,
      revision: asRevision(base.revision + 1),
      elements: {
        ...base.elements,
        "RTU-1": { ...rtu, position: { x: rtu.position.x + FT, y: rtu.position.y } },
      },
    };
    const radius = DEFAULT_LINT_CONFIG.scope_radius_ft * 304.8;
    const changed = ["RTU-1"];
    const scope = {
      ...engine.scopeFor(changed, engine.boxesIn(base, changed), engine.boxesIn(after, changed), radius),
      pairsFrom: changed,
    };
    // Unchanged B2 sits inside the edit radius of RTU-1, yet structural pair rules must not fire for an equipment move.
    const findings = engine.run(scope, { config: DEFAULT_LINT_CONFIG });
    expect(findings.filter((f) => structRules.has(f.rule))).toEqual([]);
  });

  it("moving a column out from under a seated beam still reports the unsupported beam end in lintEdit", () => {
    const before = twoBayFrame();
    const after = moveColumn(before, "C1A", -10 * FT);
    const engine = new LintEngine();
    engine.build(before, []);
    const block = lintEdit(engine, { budgetMs, before, after, changedIds: ["C1A"], options: { config: DEFAULT_LINT_CONFIG } });
    expect(block.status).toBe("ok");
    const structNew = block.new.filter((f) => f.rule === "struct.beam_end_unsupported" || f.rule === "struct.bearing_length");
    expect(structNew.some((f) => f.ids.includes("B1"))).toBe(true);
  });

  it("rechecks a load-path column below the seat search distance in both directions", () => {
    const frame = twoBayFrame();
    const column = frame.elements["C1A"] as Column;
    if (column.placement?.kind !== "line") throw new Error("C1A has no line placement");
    // Its top level still ties this short column to the roof in the load path.
    // The beam's actual gap is larger than any allowed bearing pad.
    const short = { ...column, placement: { ...column.placement, topOffsetMm: -4 * FT } };
    const before: ModelState = { ...frame, elements: { ...frame.elements, C1A: short } };
    const after = moveColumn(before, "C1A", -10 * FT);
    const engine = new LintEngine();
    engine.build(before);
    const options = { config: DEFAULT_LINT_CONFIG, onlyRules: ["struct.bearing_length", "struct.beam_end_unsupported"] };
    const gap = engine.check(options).find((f) => f.rule === "struct.bearing_length" && f.elementIds.includes("B1"));
    if (!gap) throw new Error("Expected a load-path gap at B1");
    expect(engine.check({ ...options, ids: ["C1A", "C1A"] }).map((f) => f.id)).toEqual([gap.id]);
    const lost = lintEdit(engine, { budgetMs, before, after, changedIds: ["C1A"], options });
    expect(lost.resolved).toContain(gap.id);
    expect(lost.new).toContainEqual(expect.objectContaining({ rule: "struct.beam_end_unsupported", ids: ["B1"] }));
    const restored = lintEdit(engine, { budgetMs, before: after, after: { ...before, revision: asRevision(after.revision + 1) }, changedIds: ["C1A"], options });
    expect(restored.new).toContainEqual(expect.objectContaining({ rule: "struct.bearing_length", ids: expect.arrayContaining(["B1", "C1A"]) }));
  });

  it("moving a beam into an existing MEP duct still reports clash-hard in lintEdit", () => {
    const base = twoBayFrame();
    const beam = base.elements["B1"] as Beam;
    const ductX = (beam.start.x + beam.end.x) / 2;
    const ductY = beam.start.y + 3 * FT;
    const ductZ = -200;
    const system: MepSystem = {
      id: asElementId("sys-supply-1"),
      kind: "mep_system",
      systemKind: "supply_air",
      domain: "duct",
      name: "Supply Air 1",
      version: 1,
      authoredRev: {},
    };
    const duct: RunSegment = {
      id: asElementId("duct-test-1"),
      kind: "run_segment",
      levelId: ROOF,
      systemId: system.id,
      domain: "duct",
      start: { x: ductX, y: ductY - FT, z: ductZ },
      end: { x: ductX, y: ductY + FT, z: ductZ },
      size: { shape: "rect", width: 600, height: 400 },
      links: {},
      branches: [],
      flow: 0,
      version: 1,
      authoredRev: {},
    };
    const before: ModelState = { ...base, elements: { ...base.elements, [system.id]: system, [duct.id]: duct } };
    const after = moveBeam(before, "B1", 3 * FT);
    const engine = new LintEngine();
    engine.build(before, []);
    const block = lintEdit(engine, { budgetMs, before, after, changedIds: ["B1"], options: { config: { ...DEFAULT_LINT_CONFIG, tolerance_in: 0.1 } } });
    expect(block.status).toBe("ok");
    expect(block.new.some((f) => f.rule === "clash-hard" && f.ids.includes("duct-test-1") && f.ids.includes("B1"))).toBe(true);
  });
});
