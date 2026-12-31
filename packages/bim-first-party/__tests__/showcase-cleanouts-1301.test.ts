/**
 * @jest-environment node
 *
 * Showcase P-112 (#1301-#1306): cleanouts where the code asks for them, on the Showcase's own commands. A water
 * closet, a lavatory and a bathtub drain to a manhole. The proposer (`proposeCleanouts`, what
 * `plumbing.proposeCleanouts` runs) put in exactly two cleanouts, past the tub drain's turn and at the sewer
 * junction. The closet's integral trap and the lavatory's removable trap are cleanout equivalents (708.1.6). Each
 * cleanout is PVC like its drain and keeps 18 in. clear in front of its plug (708.1.10). The tub stays vented
 * through the cleanout between its trap and its vent.
 */
import { asElementId, elementsOfKind, commandSchema, executeCommand, localBounds, resolveGeometry, partClearances, sheetProof, type PartInstance } from "@permitzip/bim-kernel";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { missingCleanoutFindings, proposeCleanouts } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel } from "../src/seed";
import { CLEANOUT_ID_PREFIX, CLEANOUT_PLAN, CLEANOUT_SANITARY_SYSTEM, CLEANOUT_SHEET, CLEANOUT_TUB } from "../src/seed/showcase-cleanouts";

const IN = 25.4;

describe("Showcase P-112: cleanouts and cleanout equivalents", () => {
  const model = createShowcaseDemoModel("showcase-cleanouts-1301");
  const cleanouts = elementsOfKind(model.elements, "part").filter((p) => p.id.startsWith(CLEANOUT_ID_PREFIX));

  it("connects the tub to its arm through one two-port trap", () => {
    const traps = elementsOfKind(model.elements, "run_fitting").filter(f => f.id.startsWith("p112-bt-drain") && f.family === "dwv.fixture_p_trap");
    expect(traps).toHaveLength(1);
    expect(traps[0]?.ports.map(p => p.link?.elementId).sort()).toEqual(["p112-bt-drain-s1", "p112-bt-drain-s2"]);
  });

  it("has two in-line PVC cleanouts: past the tub drain's turn and at the sewer junction", () => {
    expect(cleanouts.map((p) => p.typeId).sort()).toEqual(["plumbing.cleanout_inline.pvc.0150", "plumbing.cleanout_inline.pvc.0300"]);
    for (const p of cleanouts) {
      const type = model.elements[p.typeId];
      expect(type?.kind === "part_type" ? type.definition.typeValues.material_id : null).toBe("plumbing_gas.pvc_white");
    }
  });

  it("each keeps 18 in. clear in front of its plug (708.1.10), and nothing stands in it", () => {
    for (const p of cleanouts) {
      const [zone, ...more] = partClearances(model, p as PartInstance);
      expect(more).toEqual([]);
      expect(zone).toMatchObject({ id: "cleanout_access", face: "top", purpose: "service_access" });
      expect(Math.round(((zone?.max[2] ?? 0) - (zone?.min[2] ?? 0)) / IN)).toBe(18);
    }
  });

  it("uses the top of the modelled tub for the dry vent flood-level rim", () => {
    const tub = model.elements[CLEANOUT_TUB];
    if (tub?.kind !== "part") throw new Error("Missing P-112 bathtub");
    const type = model.elements[tub.typeId];
    if (type?.kind !== "part_type") throw new Error("Missing bathtub type");
    const top = localBounds(resolveGeometry(type.definition, tub.values)).max[2];
    expect(top).toBe(500);
    expect(type.definition.typeValues.rim_height).toBe(top);
  });

  it("the check flags nothing left on P-112's drains, the proposer agrees, and the tub stays vented", () => {
    expect(missingCleanoutFindings(model.elements, asElementId(CLEANOUT_SANITARY_SYSTEM))).toEqual([]);
    const pipes = elementsOfKind(model.elements, "run_segment").filter((s) => s.systemId === CLEANOUT_SANITARY_SYSTEM).map((s) => s.id);
    const again = proposeCleanouts(model, { roomIds: pipes });
    expect("refused" in again ? again.refused : [again.ghosts.length, again.passes]).toEqual([0, true]);
    expect("refused" in again ? "" : again.summary).toMatch(/7 required spots are already served/);
    const engine = new LintEngine(activeLintRules());
    engine.build(model, []);
    const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } }).concat(engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }));
    const onP112 = findings.filter((f) => f.elementIds.some((id) => id.startsWith("p112-")));
    // No cleanout, venting (unvented-fixture-trap among them) or clearance finding on P-112.
    expect(onP112.filter((f) => /cleanout|vent|trap|clearance/.test(f.rule)).map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
    expect(engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule === "unvented-fixture-trap").map((f) => f.elementIds[0])).toEqual(["p119-lav-f"]); // P-119's capped vent, drawn to be reported.
  });

  it("prints clean on its sheet, in imperial and metric", () => {
    expect(model.elements[CLEANOUT_SHEET]).toMatchObject({ kind: "sheet", number: "P-112" });
    expect(model.elements[CLEANOUT_PLAN]?.kind).toBe("view");
    const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!metric.ok) throw new Error(metric.error.message);
    for (const m of [model, metric.model]) {
      const proof = sheetProof(m, CLEANOUT_SHEET, { projectName: "MutinyBIM Showcase" });
      expect(proof.counts.collision).toBe(0);
      expect(proof.findings.filter((f) => f.kind === "unit_leak" && f.source === "generated")).toEqual([]);
    }
  });
});
