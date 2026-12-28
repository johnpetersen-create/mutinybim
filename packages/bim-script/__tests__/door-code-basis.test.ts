/**
 * @jest-environment node
 *
 * Which code a door's landing is checked under. A commercial building was told "IRC R311.3, 36 in." because the check
 * used the residential code for every model. The basis now comes from the building code and the whole-building
 * occupancy the model records. A named code_basis still wins, and a model that records neither is told what was assumed.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type Command, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, linkedIndexesFromSources, LintEngine, type Finding } from "@permitzip/bim-lint";
import { DOOR_CLEARANCE_RULES, EXTERIOR_DOOR_LANDING_RULE, recordedLandingBasis } from "@permitzip/bim-pack-architecture";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { checks, defineScript, modelSliceSchema, runScript, sliceModel } from "../src";

const IN = 25.4;
/** The outside face of the 6 in. wall is 3 in. off its centerline, on the side the door doesn't swing to. */
const FACE = 3;

function run(m: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const res = executeCommand(model, command);
    if (!res.ok) throw new Error(res.error.message);
    return res.model;
  }, m));
}

/** A synthetic shop front: an exterior door with one low beam 12 in. and one 40 in. out from the wall face. */
function shop(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  const empty: ModelState = { modelId: "door-code-basis-test", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
  const beam = (id: string, out: number): Command => {
    const y = -(FACE + out + 2) * IN;
    return { type: "create_element", elementId: id, levelId: "L1", kind: "beam", classId: "struct.beam", placement: { kind: "line", start: { x: 1000, y }, end: { x: 3000, y } }, baseOffsetMm: 914, size: { widthMm: 4 * IN, depthMm: 4 * IN } };
  };
  return run(empty, [
    { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { heightMm: 2700, thicknessMm: 6 * IN } },
    { type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: 2000, side: 1, mark: "D1", size: { widthMm: 36 * IN, heightMm: 80 * IN }, values: { "architecture.is_external": true } },
    beam("near", 12),
    beam("far", 40),
  ]);
}

let n = 0;
function decide(key: string, value: string, more: Partial<Extract<Command, { type: "record_determination" }>> = {}): Command {
  return { type: "record_determination", determinationId: `det-${++n}`, subject: { kind: "model" }, key, value, inputs: [], reasoning: "Synthetic test record.", decidedBy: "Test", confidence: "high", ...more };
}
/** What Model settings > Codes saves. */
const code = (instrument: string, edition: string): Command =>
  decide("code_of_record.building", `${instrument} ${edition}`, { edition, inputs: [{ key: "instrument", value: instrument }, { key: "edition", value: edition }] });
const occupancy = (value: string): Command => decide("occupancy", value);

const config = { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" as const };
function check(model: ModelState, params?: Readonly<Record<string, string | number>>): Finding[] {
  const engine = new LintEngine();
  engine.build(model);
  const rule_overrides = params ? Object.fromEntries(DOOR_CLEARANCE_RULES.map((id) => [id, { params }])) : {};
  return engine.check({ config: { ...config, rule_overrides }, onlyRules: DOOR_CLEARANCE_RULES });
}
const on = (found: readonly Finding[], id: string) => found.filter((f) => f.elementIds.includes(id));

beforeAll(() => installFirstPartyAddOns());

describe("the code a door landing is checked under", () => {
  it("checks a commercial building under the IBC: 44 in., and never cites the residential code", () => {
    const found = check(run(shop(), [code("IBC", "2021")]));
    expect(on(found, "near")).toHaveLength(1);
    expect(on(found, "far")).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE, severity: "error" })]);
    for (const f of found) {
      expect(f.message).toContain("(clear floor: 2021 IBC 1010.1.5/VCC 44 in.)");
      expect(f.message).not.toMatch(/IRC|VRC|assumed/);
      expect(f.fix?.hint).not.toContain("assumed");
    }
  });

  it("keeps the IRC and its 36 in. for a residential building", () => {
    const found = check(run(shop(), [code("IRC", "2021")]));
    expect(on(found, "far")).toEqual([]);
    expect(on(found, "near")).toEqual([expect.objectContaining({ message: expect.stringContaining("(clear floor: IRC R311.3/VRC 36 in.)") })]);
  });

  it("assumes the deeper landing when the model doesn't say, and says so and how to set it", () => {
    const found = check(shop());
    expect(on(found, "far")).toHaveLength(1);
    for (const f of found) {
      expect(f.message).toContain("(assumed 2021 IBC 1010.1.5/VCC 44 in.; set code_basis)");
      expect(f.fix?.hint).toMatch(/doesn't say which building code applies.*Model settings > Codes.*code_basis/);
    }
  });

  it("lets a named code_basis or depth win over what the model records", () => {
    const commercial = run(shop(), [code("IBC", "2021")]);
    const irc = check(commercial, { code_basis: "IRC R311.3" });
    expect(on(irc, "far")).toEqual([]);
    expect(on(irc, "near")[0]?.message).toContain("IRC R311.3/VRC 36 in.");
    expect(on(check(run(shop(), [code("IRC", "2021")]), { code_basis: "IBC 1010.1.5" }), "far")[0]?.message).toContain("clear floor: 2021 IBC 1010.1.5/VCC 44 in.");
    // A depth of the project's own rests on no code when none is recorded.
    expect(on(check(shop(), { landing_depth_in: 48 }), "far")[0]?.message).toContain("(clear floor: 48 in. set)");
  });

  it.each<[string, () => Command[], string | null]>([
    ["nothing recorded", () => [], null],
    ["the IBC", () => [code("IBC", "2021")], "IBC 1010.1.5"],
    ["the 2018 IBC, where landings are 1010.1.6", () => [code("IBC", "2018")], "IBC 1010.1.6"],
    ["the IBC typed as a label alone", () => [decide("code_of_record.building", "2021 International Building Code")], "IBC 1010.1.5"],
    ["the IRC typed as a label alone", () => [decide("code_of_record.building", "International Residential Code 2021")], "IRC R311.3"],
    ["the IBC and Group R-3", () => [code("IBC", "2021"), occupancy("R-3")], "IBC 1010.1.5 Exception"],
    ["the IBC and Group R-2, whose exception is only inside a unit", () => [code("IBC", "2021"), occupancy("R-2")], "IBC 1010.1.5"],
    ["Group R-5 alone", () => [occupancy("Group R-5")], "IRC R311.3"],
    ["Group B alone", () => [occupancy("B")], "IBC 1010.1.5"],
    ["two whole-building occupancies", () => [occupancy("B"), occupancy("R-3")], null],
    ["another country's code", () => [code("NBC", "2020")], null],
    ["another country's code and Group B", () => [code("NBC", "2020"), occupancy("B")], null],
    ["a code naming both", () => [decide("code_of_record.building", "IBC and IRC 2021")], null],
    ["a draft", () => [{ ...code("IRC", "2021"), status: "draft" } as Command], null],
    ["another discipline's code", () => [decide("code_of_record.structural", "IBC 2021", { edition: "2021" })], null],
    ["one room's occupancy", () => [decide("occupancy", "R-3", { subject: { kind: "element", id: "wall" } })], null],
  ])("reads %s", (_, commands, basis) => {
    expect(recordedLandingBasis(run(shop(), commands()).elements)).toBe(basis);
  });

  it("keeps the assumption inside the 160-character message for a linked door with a long name", () => {
    const x = 20_000;
    const box: [number, number, number, number, number, number] = [x - 18 * IN, -3 * IN, 0, x + 18 * IN, 3 * IN, 80 * IN];
    const linked: LinkedSurfaceSource = {
      modelId: "ifc-arch", label: "Synthetic.ifc", discipline: "architecture", storeys: [{ name: "Level 1", elevationMm: 0 }],
      elements: [{ globalId: "ifc-door", name: "Exterior storefront double door with sidelights and transom", ifcClass: "IfcDoor", kind: "door", storey: "Level 1", box, hull: [box[0], box[1], box[3], box[1], box[3], box[4], box[0], box[4]] }],
    };
    const model = run(shop(), [{ type: "create_element", elementId: "through", levelId: "L1", kind: "beam", classId: "struct.beam", placement: { kind: "line", start: { x, y: -1500 }, end: { x, y: 1500 } }, baseOffsetMm: 914, size: { widthMm: 100, depthMm: 100 } }]);
    const engine = new LintEngine();
    engine.build(model, linkedIndexesFromSources([linked]));
    const [f] = on(engine.check({ config, onlyRules: DOOR_CLEARANCE_RULES }), "through");
    expect(f?.message).toMatch(/^Linked door "Exter.*landings on both sides.*\(assumed 2021 IBC 1010\.1\.5\/VCC 44 in\.; set code_basis\)$/);
    expect(f!.message.length).toBeLessThanOrEqual(160);
  });

  it("reads the same records in a script that doesn't name them in its reads", async () => {
    const script = defineScript({
      kind: "layout", reads: { levels: true, kinds: ["wall", "opening", "beam"] }, parameters: {},
      run(ctx) {
        ctx.report("out", checks.doorClearance(ctx).map((f) => [f.elementIds.find((id) => id !== "door"), f.message.replace(/^.*\(/, "(")]).sort());
      },
    });
    const out = async (model: ModelState) => {
      const slice = modelSliceSchema.parse(sliceModel(model, script.manifest.reads, [], SERVER_FEATURES));
      const res = await runScript(script, { slice, values: {}, scriptHash: "door-code-basis" });
      if (res.kind !== "edits") throw new Error(JSON.stringify(res));
      return res.report?.find((r) => r.label === "out")?.value;
    };
    const ibc = "(clear floor: 2021 IBC 1010.1.5/VCC 44 in.)";
    expect(await out(run(shop(), [code("IBC", "2021")]))).toEqual([["far", ibc], ["near", ibc]]);
    expect(await out(run(shop(), [occupancy("R-5")]))).toEqual([["near", "(clear floor: IRC R311.3/VRC 36 in.)"]]);
  });
});
