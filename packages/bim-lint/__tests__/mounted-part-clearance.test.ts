/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * The clash check looks for intruders where a mounted part's clearance zones are.
 *
 * Fails on the previous code: with the part turned over or on its side, a duct in the space the zone should keep clear
 * passed, and one in the empty space where the type was drawn was reported.
 */
import { CLEARANCE_FACES, partClearances, PART_MOUNTS, withUpgradePolicy, type ClearanceZone, type PartInstance, type PartMount, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { dedicatedSpaceInstance, dedicatedSpaceZone } from "@permitzip/bim-pack-electrical";
import { lintEdit } from "../src";
import { clearanceReach } from "../src/clearance-reach";
import { config, engineFor, FT, Model, rulesFired, SUPPLY } from "./fixtures";

const AT = { x: 6000, y: 6000 };
const BASE = 2700;
const TOP: ClearanceZone = { id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: 150 };
const DUCT = { shape: "rect", width: 100, height: 60 } as const;

/** A 1200 x 600 x 80 housing drawn standing on its insertion point. */
const housing = (...clearances: ClearanceZone[]): PartTypeDefinition => ({
  familyName: "Sample panel", typeName: "1200 x 600", category: "electrical_equipment", typeParams: [], typeValues: {}, instanceParams: [],
  geometry: [{ kind: "box", center: [0, 0, 40], size: [1200, 600, 80] }], symbol: [{ kind: "rect", center: [0, 0], size: [1200, 600] }],
  tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" }, connectors: [], clearances,
});

function placed(mount: PartMount | undefined, rotationDeg: number, ...clearances: ClearanceZone[]): Model {
  const m = new Model();
  m.ok({ type: "place_part", partId: "p-1", typeId: "panel", partType: housing(...clearances), levelId: "lvl-1", position: AT, offsetMm: BASE, rotationDeg, mark: "P-1", ...(mount ? { mount } : {}) });
  return m;
}

/** A duct between two points of the part's own turned plan frame, its middle `z` above the insertion point. */
function duct(m: Model, id: string, rotationDeg: number, from: readonly [number, number], to: readonly [number, number], z: number): string[] {
  const a = (rotationDeg * Math.PI) / 180;
  const at = ([x, y]: readonly [number, number]) => [(AT.x + x * Math.cos(a) - y * Math.sin(a)) / FT, (AT.y + x * Math.sin(a) + y * Math.cos(a)) / FT] as const;
  return m.duct(id, SUPPLY, [at(from), at(to)], (BASE + z) / FT, DUCT);
}

const found = (m: Model, rule: string) => (rulesFired(m.head).get(rule) ?? []).filter((message) => /P-1/.test(message));

describe.each([0, 30, 90, 215])("a duct near a mounted part turned %s degrees in plan", (turn) => {
  const hits = (mount: PartMount | undefined, from: readonly [number, number], to: readonly [number, number], z: number) => {
    const m = placed(mount, turn, TOP);
    duct(m, "sa", turn, from, to, z);
    return found(m, "clearance-intrusion");
  };

  it("as drawn, the zone is over the housing", () => {
    expect(hits(undefined, [-300, 0], [300, 0], 155)).toEqual([expect.stringMatching(/into P-1's wiring space \(.* top\)/)]);
    expect(hits(undefined, [-300, 0], [300, 0], -155)).toEqual([]);
  });

  it("turned over, it is below", () => {
    expect(hits("turned_over", [-300, 0], [300, 0], -155)).toEqual([expect.stringMatching(/into P-1's wiring space \(.* bottom\)/)]);
    expect(hits("turned_over", [-300, 0], [300, 0], 155)).toEqual([]);
  });

  it("on its side, it is beside", () => {
    expect(hits("on_side", [-155, -200], [-155, 200], 400)).toEqual([expect.stringMatching(/into P-1's wiring space \(.* back\)/)]);
    // Over the housing as drawn, and clear of it as placed.
    expect(hits("on_side", [300, -200], [300, 200], 155)).toEqual([]);
  });
});

describe("the reach index", () => {
  const zones = CLEARANCE_FACES.map((face): ClearanceZone => ({ id: face, name: face, purpose: "keep_out", face, depth: 2500, width: 1800, height: 1500 }));

  it.each(PART_MOUNTS)("holds every zone the rule tests, %s, however a wall slides it", (mount) => {
    let slid = 0;
    for (const turn of [0, 30, 90, 215]) {
      for (const gap of [-2000, -700, 700, 2000]) {
        const m = placed(mount, turn, ...zones);
        const box = clearanceReach(m.head.elements, m.head.elements["p-1"] as PartInstance)?.box;
        if (!box) throw new Error("no reach filed");
        const still = partClearances(m.head, m.head.elements["p-1"] as PartInstance);
        const a = (turn * Math.PI) / 180;
        for (const [id, along] of [["wx", true], ["wy", false]] as const) {
          const local = (x: number, y: number) => ({ x: AT.x + x * Math.cos(a) - y * Math.sin(a), y: AT.y + x * Math.sin(a) + y * Math.cos(a) });
          withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: along ? local(-4000, gap) : local(gap, -4000), end: along ? local(4000, gap) : local(gap, 4000) }, size: { heightMm: 3000, thicknessMm: 100 } }));
        }
        partClearances(m.head, m.head.elements["p-1"] as PartInstance).forEach((zone, i) => {
          if (zone.min[0] !== still[i]?.min[0] || zone.min[1] !== still[i]?.min[1]) slid += 1;
          for (const c of zone.corners) {
            expect(c.x).toBeGreaterThanOrEqual(box.min.x - 1e-6);
            expect(c.x).toBeLessThanOrEqual(box.max.x + 1e-6);
            expect(c.y).toBeGreaterThanOrEqual(box.min.y - 1e-6);
            expect(c.y).toBeLessThanOrEqual(box.max.y + 1e-6);
          }
        });
      }
    }
    expect(slid).toBeGreaterThan(0);
  });

  it("a duct drawn into the far end of a zone that is now beside the part is reported by the edit itself", () => {
    // 3 m deep: a type's top zone, now reaching 3 m out from the back of the part. The duct is far from the part's body.
    const m = placed("on_side", 30, { ...TOP, depth: 3000 });
    const engine = engineFor(m.head);
    const before = m.head;
    const changedIds = duct(m, "sa", 30, [-2900, -200], [-2900, 200], 0);
    const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config() }, budgetMs: Number.POSITIVE_INFINITY });
    expect(block.new.filter((f) => f.rule === "clearance-intrusion").map((f) => f.msg)).toEqual([expect.stringMatching(/into P-1's wiring space/)]);
  });
});

it("a duct beside the housing is found in a side zone whose height now runs sideways, with a wall behind the housing or not", () => {
  // The housing is x -80 to 0 and the zone x -1000 to 0. The wall, x -200 to -100, must not push the zone off the housing.
  for (const wall of [false, true]) {
    const m = placed("on_side", 0, { ...TOP, face: "left", height: 1000 });
    if (wall) withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: AT.x - 150, y: AT.y - 3000 }, end: { x: AT.x - 150, y: AT.y + 3000 } }, size: { heightMm: 6000, thicknessMm: 100 } }));
    duct(m, "sa", 0, [-40, 345], [-40, 900], 0);
    expect(found(m, "clearance-intrusion").filter((message) => /duct/i.test(message))).toHaveLength(1);
  }
});

it.each(PART_MOUNTS)("a hung part, %s: a duct in the zone at its housing is reported, by the check and by the edit, and one at its wire ends is not", (mount) => {
  // Wires 1500 long off the drawn top, marked as holding the part up. Both ducts run along the part's y.
  const def = housing(TOP);
  const type: PartTypeDefinition = { ...def, geometry: [...def.geometry, ...[-550, 550].map((x) => ({ kind: "cylinder" as const, axis: "z" as const, center: [x, 0, 830] as [number, number, number], radius: 3, height: 1500, support: true }))] };
  const hits = (out: number) => {
    const m = new Model();
    withUpgradePolicy(() => true, () => m.ok({ type: "place_part", partId: "p-1", typeId: "panel", partType: type, levelId: "lvl-1", position: AT, offsetMm: BASE, rotationDeg: 30, mark: "P-1", mount }));
    const part = m.head.elements["p-1"] as PartInstance;
    const corners = partClearances(m.head, part).flatMap((zone) => zone.corners);
    const box = clearanceReach(m.head.elements, part)?.box;
    expect(Math.min(...corners.map((c) => c.x)) - (box?.min.x ?? NaN)).toBeGreaterThanOrEqual(-1e-6);
    expect((box?.max.x ?? NaN) - Math.max(...corners.map((c) => c.x))).toBeGreaterThanOrEqual(-1e-6);
    const engine = engineFor(m.head);
    const before = m.head;
    const [x, z] = mount === "on_side" ? [-out, 0] : [0, -out];
    const changedIds = duct(m, "sa", 30, [x, -200], [x, 200], z);
    const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config() }, budgetMs: Number.POSITIVE_INFINITY });
    return [found(m, "clearance-intrusion").length, block.new.filter((f) => f.rule === "clearance-intrusion").length];
  };
  expect(hits(155)).toEqual([1, 1]);
  expect(hits(1655)).toEqual([0, 0]);
});

describe.each(["type", "instance"] as const)("an electrical dedicated space set on the %s", (scope) => {
  const zone = dedicatedSpaceZone(null);
  const panel = (mount: PartMount | undefined) => {
    const m = scope === "type" ? placed(mount, 30, zone) : placed(mount, 30);
    if (scope === "instance") m.ok({ type: "set_part_clearances", id: "p-1", scope, overrides: { [zone.id]: dedicatedSpaceInstance(zone) } });
    return m;
  };

  // The top and bottom of the housing as it stands, from the insertion point.
  it.each([[undefined, 80, 0], ["turned_over", 0, -80], ["on_side", 600, -600]] as const)("mount %s: a duct anywhere over or under the equipment is reported, from the floor to 6 ft above it", (mount, top, bottom) => {
    const hits = (z: number, x = -40) => {
      const m = panel(mount);
      duct(m, "sa", 30, [x, -400], [x, 400], z);
      return found(m, "dedicated-space-intrusion").length;
    };
    expect([top + 400, top + 1700, top + 2000].map((z) => hits(z))).toEqual([1, 1, 0]);
    // Just under the housing, and just over the floor.
    expect([bottom - 200, 100 - BASE].map((z) => hits(z))).toEqual([1, 1]);
    // Outside the footprint, at the same heights.
    expect([top + 400, bottom - 200].map((z) => hits(z, 1000))).toEqual([0, 0]);
  });
});
