/**
 * @jest-environment node
 *
 * Which equipment a thermostat runs: what its control link says, else what its
 * space's zone says. With neither, nothing.
 */
import { asElementId, EffectGraph, effectReads, EffectRun, type BimElement, type PartInstance, type ServiceLink, type Space, type Zone } from "@permitzip/bim-kernel";
import { MECHANICAL_EFFECTS } from "@permitzip/bim-pack-mechanical";
import { Building, TYPES } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const thermostat = { ...TYPES.receptacle, familyName: "Thermostat", typeName: "Wall" };

function building(...more: BimElement[]) {
  const b = new Building();
  b.ok({ type: "place_part", partId: "t1", typeId: "type-t", partType: thermostat, levelId: "lvl-1", position: { x: 1000, y: 1000 }, mark: "T-1", values: {} });
  b.place("fan1", "mech1", {}, "F-1", { x: 9000, y: 0 });
  b.place("fan2", "mech1", {}, "F-2", { x: 12000, y: 0 });
  return { ...b.head.elements, ...Object.fromEntries(more.map((e) => [e.id, e])) };
}
const space: Space = {
  id: asElementId("sp1"), kind: "space", version: 1, authoredRev: {}, number: "101", name: "Office", levelId: asElementId("lvl-1"), origin: { kind: "drawn" },
  bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }] },
};
const zone: Zone = { id: asElementId("z1"), kind: "zone", version: 1, authoredRev: {}, name: "Office", purpose: "thermal", spaceIds: [asElementId("sp1")], servedBy: asElementId("fan1") };
const link: ServiceLink = {
  id: asElementId("lnk"), kind: "service_link", version: 1, authoredRev: {}, trade: "mechanical", role: "branch", description: "Start",
  source: { elementId: asElementId("t1"), port: "out", positions: [] }, members: [{ elementId: asElementId("fan2"), connector: "in" }], design: { mechanical: { kind: "control" } },
};

/** A run whose handles are turned by where they are. */
class Turned extends EffectRun {
  constructor(readonly of: EffectGraph) { super(of); }
  turn(elementId: string, on: boolean, position?: number) {
    const found = this.of.handle(elementId, position);
    if (!found) throw new Error(`nothing to turn on ${elementId}`);
    this.put(found.node, on);
  }
}

const runOf = (elements: Readonly<Record<string, BimElement>>) => {
  const graph = new EffectGraph(effectReads(MECHANICAL_EFFECTS, elements));
  return { graph, run: new Turned(graph) };
};

describe("thermostats", () => {
  it("runs the equipment its zone names, only while it calls", () => {
    const { run } = runOf(building(space, zone));
    expect([run.isRunning("fan1"), run.because("fan1"), run.isRunning("fan2")]).toEqual([false, ["Call from T-1"], null]);
    run.turn("t1", true);
    expect(run.isRunning("fan1")).toBe(true);
  });

  it("goes by a control link before the zone", () => {
    const { run } = runOf(building(space, zone, link));
    run.turn("t1", true);
    expect([run.isRunning("fan1"), run.isRunning("fan2")]).toEqual([null, true]);
  });

  it("runs nothing when the model doesn't say, and says what to add", () => {
    const { graph } = runOf(building(space));
    expect([...graph.elements()]).toEqual([]);
    expect(graph.unstated).toEqual([expect.stringMatching(/what T-1 runs.*control link.*zone/)]);
    expect(runOf({} as Record<string, PartInstance>).graph.unstated).toEqual([]);
  });
});
