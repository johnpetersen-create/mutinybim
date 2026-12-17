/**
 * @jest-environment node
 *
 * A part type that stores a formula with asin, acos, atan or atan2 needs a
 * peer that evaluates them: an older one would take the record and fail on
 * the formula. Writers refuse it, in words, while such a peer is connected;
 * the model server doesn't send it to one (`partTypeProtocolFeatures`).
 * Fails before: the new functions were stored with no gate at all.
 */
import { partTypeIssues, DEFAULT_SETTINGS, PARTS_FORMULA_INVERSE_TRIG_FEATURE, storedFormulas, exampleFloorDrain, executeCommand, partTypeProtocolFeatures, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "../src";

const level = (): ModelState => {
  const r = executeCommand({ modelId: "formula-peers", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};

function attempt(command: Command, reads: (feature: string | null) => boolean): string {
  const r = withUpgradePolicy(reads, () => executeCommand(level(), command));
  return r.ok ? "" : r.error.message;
}

const drain = exampleFloorDrain();
/** The same drain with an angle worked out by an inverse sine. */
const trig: PartTypeDefinition = { ...drain, instanceParams: [...drain.instanceParams, { name: "theta", label: "Theta", kind: "angle", formula: "asin(0.5)" }] };
const place = (partType: PartTypeDefinition): Command => ({ type: "place_part", partId: "d-1", typeId: "drain", partType, levelId: "lvl-1", position: { x: 0, y: 0 } });

describe("part formulas and older peers", () => {
  it("a part type knows the features its formulas need, wherever the formula is stored", () => {
    expect(partTypeProtocolFeatures(drain)).toEqual([]);
    expect(partTypeProtocolFeatures(trig)).toEqual([PARTS_FORMULA_INVERSE_TRIG_FEATURE]);
    // A connector's position is a stored formula too.
    const connector: PartTypeDefinition = { ...drain, connectors: drain.connectors.map((c) => ({ ...c, position: [0, 0, { formula: "-(body_depth + outlet_length) * cos(atan2(0, 1))" }] })) };
    expect(storedFormulas(connector)).toContain("-(body_depth + outlet_length) * cos(atan2(0, 1))");
    expect(partTypeProtocolFeatures(connector)).toEqual([PARTS_FORMULA_INVERSE_TRIG_FEATURE]);
  });

  it("checks service clearances, motor loads and pasted drawing formulas as strictly as model dimensions", () => {
    const part: PartTypeDefinition = {
      ...drain,
      connectors: drain.connectors.map(c => ({ ...c, motorHp: { param: "missing_motor" } })),
      clearances: [{ id: "service", purpose: "service_access", name: "Access", face: "front",
        depth: { param: "missing_depth" }, width: { formula: "atan2(1, 2)" }, offset: { formula: "1 +" } }],
      symbol: [{ kind: "circle", radius: { formula: "2 *" }, center: [0, 0] }],
    };
    const fields = partTypeIssues(part).map(i => i.field);
    expect(fields).toEqual(expect.arrayContaining(["missing_motor", "missing_depth", "clearances.service", "geometry"]));
    expect(storedFormulas(part).filter(f => f === "atan2(1, 2)")).toHaveLength(1);
    expect(partTypeProtocolFeatures(part)).toContain(PARTS_FORMULA_INVERSE_TRIG_FEATURE);
  });

  it("is refused while a peer can't evaluate it, and saved once every peer can", () => {
    const none = (): boolean => false;
    // The plain drain needs nothing new.
    expect(attempt(place(drain), none)).toBe("");
    expect(attempt(place(trig), none)).toMatch(/can't be saved yet: .* can't work out formulas with asin, acos, atan or atan2/);
    expect(attempt(place(trig), (f) => f === PARTS_FORMULA_INVERSE_TRIG_FEATURE)).toBe("");
  });
});
