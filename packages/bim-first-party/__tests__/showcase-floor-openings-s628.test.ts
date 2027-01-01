/**
 * @jest-environment node
 *
 * Showcase S-628: a cantilevered floor with a stair opening and an angled edge, on walls whose corner, tee, splice,
 * backing and beam pocket are stated.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { commandSchema, executeCommand, sheetProof, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { floorFramingOf, gravityTransferOf, patternedSupports, wallFramingOf } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { FLOOR_OPENINGS_IDS as ids, FLOOR_OPENINGS_SHEET, floorOpeningsValues } from "../src/seed/showcase-floor-openings";

const model = createShowcaseDemoModel("showcase-s628");
const run = (m: ModelState, ...cmds: Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((acc, c) => {
  const r = executeCommand(acc, commandSchema.parse(c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}, m));
const floor = (m: ModelState) => withModelStatePacks(m, () => floorFramingOf(m.elements, m.elements[ids.floorFraming]!)!);
const wall = (id: string) => withModelStatePacks(model, () => wallFramingOf(model.elements, model.elements[id]!)!);

describe("Showcase S-628: floor openings, a cantilever and wall details", () => {
  it("frames the floor round the stair and out to the angled edge", () => {
    const r = floor(model);
    expect(r.findings.filter((f) => f.severity !== "info").map((f) => f.message)).toEqual([]);
    const count = (role: string) => r.members.filter((x) => x.role === role).length;
    expect([count("header"), count("trimmer"), count("tail_joist")]).toEqual([4, 4, 4]);
    // The free edge runs from 228 in. to 210 in. over 12 ft: no two joists that reach it end alike.
    const over = r.members.filter((x) => /free$/.test(x.key) && x.role !== "trimmer");
    expect(over.length).toBeGreaterThan(4);
  });
  it("refuses a longer backspan than the tail joists have", () => {
    const m = run(model, { type: "set_element_values", elementIds: [ids.floorFraming], values: floorOpeningsValues(8) } as Command);
    expect(floor(m).findings.filter((f) => f.severity === "error").map((f) => f.message).join()).toMatch(/can't run back the 8'-0" stated/);
  });
  it("frames each wall complete, with the details that were stated", () => {
    for (const id of Object.values(ids.framing)) expect([id, wall(id).findings.filter((f) => f.severity !== "info").map((f) => f.message)]).toEqual([id, []]);
    const keys = (id: string, start: string) => wall(id).members.filter((x) => x.key.startsWith(start)).length;
    expect(keys(ids.framing.east, "corner-")).toBe(2);
    expect(keys(ids.framing.east, "tee-")).toBe(1);
    expect(wall(ids.framing.east).members.filter((x) => x.role === "backing")).toHaveLength(2);
    expect(wall(ids.framing.south).members.filter((x) => x.role === "pocket_stud")).toHaveLength(5);
  });
  it("carries the back wall's heavier load, with nothing live on the overhang, down to its footing", () => {
    const path = withModelStatePacks(model, () => gravityTransferOf(model.elements, model.elements[ids.transfer]!, "imperial")!);
    expect(path.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
    const more = patternedSupports(path.result, path.heaviest);
    expect(more.map((p) => [p.kind, p.id])).toEqual([["wall", ids.walls.west], ["foundation", ids.footings.west]]);
    for (const p of more) expect(p.heaviest.floor_live).toBeGreaterThan(p.full.floor_live * 1.02);
  });
  it("prints clean on its sheet", () => {
    expect(sheetProof(model, FLOOR_OPENINGS_SHEET, { projectName: "Showcase" }).findings.map((f) => f.message)).toEqual([]);
  });
});
