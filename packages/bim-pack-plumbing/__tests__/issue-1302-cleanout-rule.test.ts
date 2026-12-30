/**
 * @jest-environment node
 *
 * One cleanout rule for the model check and the proposer (#1301, #1302, #1303), under the 2021 Virginia
 * Plumbing Code (built on the IPC 2021):
 *
 *  - #1301: cleanout equivalents count (VPC/IPC 2021 708.1.6). A lavatory's or sink's removable P-trap serves
 *    drain piping up to one size larger than the trap (708.1.5 Exception 1); a water closet's integral trap serves
 *    its drain, but never the building drain/sewer junction (708.1.3). A tub's concealed trap serves nothing.
 *    The check flagged the 90° bends in the kitchen sink, lavatory and washer trap arms.
 *  - 708.1.4: the cleanout at one change of direction serves the changes in the 40 ft after it.
 *  - #1302: `plumbing.proposeCleanouts` proposed one cleanout where the check flagged nine. Both now read
 *    `cleanoutRequirements`: the proposal is exactly the unserved spots, and once it is placed the check is clear.
 *  - #1303: the base of a stack is an IPC 2015 (708.3.4) spot and the upper end of a drain a UPC (707.4) one; the
 *    VPC 2021 asks for neither. Condensate drains aren't 708's.
 */
import { asElementId, builtinPartType, elementsOfKind, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type RunSize } from "@permitzip/bim-kernel";
import { acceptCleanoutsCommand, cleanoutEditionDefaults, cleanoutInlineType, fixtureCleanoutEquivalent, missingCleanoutFindings, proposeCleanouts, resolvePlumbingCodeRulesFromEntry, type CleanoutAnswer } from "../src";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

class TestBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const CONDENSATE = { id: "sys-cd", kind: "condensate" as const, name: "Condensate" };

function starter(id: string): PartTypeDefinition {
  const t = builtinPartType(id);
  if (!t) throw new Error(`missing ${id}`);
  return t.definition;
}
const LAV = "builtin:plumbing-hand-sink@1"; // a wall-hung lavatory, 1-1/2" trap
const SINK = "builtin:plumbing-sink-1@1"; // 1-1/2" trap
const WC = "builtin:plumbing-wc-flush-tank@1"; // 3", integral trap
const MANHOLE = "builtin:plumbing-sanitary-manhole-existing@1";
const TUB: PartTypeDefinition = {
  familyName: "Bathtub",
  typeName: "Alcove 60 x 30",
  category: "plumbing_fixture",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "w", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 1.5 * IN, flowDirection: "out" }],
  geometry: [{ kind: "box", center: [0, 0, 200], size: [1500, 760, 400] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [1500, 760] }],
  source: { kind: "builtin", libraryVersion: "test" },
};

const code = (b: TestBuilding, codeRules: Record<string, unknown>) =>
  b.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: codeRules as never } });

/**
 * A fixture 2 ft above the floor at `points[0]`; its drain drops to 2 ft below the floor and runs through `points`,
 * turning at each. `then` carries the drain on from its far end, straight out first, at another size.
 */
function fixtureDrain(
  b: TestBuilding,
  typeId: string,
  def: PartTypeDefinition,
  drainIn: number,
  points: readonly { x: number; y: number }[],
  mark: string,
  then?: { readonly sizeIn: number; readonly points: readonly { x: number; y: number }[] },
): void {
  b.ok({ type: "place_part", partId: `fx-${mark}`, typeId, partType: def, levelId: "lvl-1", position: points[0] as { x: number; y: number }, offsetMm: 2 * FT, rotationDeg: 0, mark });
  const connectorId = def.connectors.find((c) => c.systemKind === "sanitary")?.id ?? "w";
  b.ok({ type: "route_run", idPrefix: `arm-${mark}`, levelId: "lvl-1", domain: "pipe", size: PVC(drainIn), elevationMm: -2 * FT, system: SAN, from: { kind: "part", partId: `fx-${mark}`, connectorId }, points: [...points] });
  if (!then) return;
  const last = points[points.length - 1] as { x: number; y: number };
  const end = elementsOfKind(b.head.elements, "run_segment").find((s) => s.id.startsWith(`arm-${mark}`) && Math.hypot(s.end.x - last.x, s.end.y - last.y) < 1);
  if (!end) throw new Error("no drain end");
  b.ok({ type: "route_run", idPrefix: `drain-${mark}`, levelId: "lvl-1", domain: "pipe", size: PVC(then.sizeIn), system: SAN, from: { kind: "run_end", elementId: end.id, port: "end" }, points: [...then.points] });
}

function proposal(m: ModelState): CleanoutAnswer {
  const ids = elementsOfKind(m.elements, "run_segment").filter((s) => s.systemId === SAN.id || s.systemId === CONDENSATE.id).map((s) => s.id);
  const a = proposeCleanouts(m, { roomIds: ids });
  if ("refused" in a) throw new Error(a.refused);
  return a;
}
const reasons = (m: ModelState) => missingCleanoutFindings(m.elements, asElementId(SAN.id)).map((f) => f.reason);

/** The proposal is the check's findings, spot for spot, and once placed the check is clear. */
function expectAgree(b: TestBuilding): void {
  const flagged = reasons(b.head);
  const a = proposal(b.head);
  const spot = { direction_change: "direction_change", spacing: "spacing", building_exit: "sewer_connection", stack_base: "stack_base", upper_end: "upper_end" } as const;
  expect(a.ghosts.map((g) => g.spot).sort()).toEqual(flagged.map((r) => spot[r]).sort());
  expect(a.passes).toBe(flagged.length === 0);
  if (a.ghosts.length === 0) return;
  const cmd = acceptCleanoutsCommand(b.head, a.ghosts);
  if (typeof cmd === "string") throw new Error(cmd);
  b.ok(cmd);
  expect(reasons(b.head)).toEqual([]);
  expect(proposal(b.head).passes).toBe(true);
}

function verifyAccess(b: TestBuilding, mark: string, kind: "removable_trap" | "integral_trap" | "unverified", reachFt?: number): void {
  b.ok({
    type: "set_element_values",
    elementIds: [`fx-${mark}`],
    values: { "plumbing_gas.cleanout_access": kind, "plumbing_gas.cleanout_first_turn_mm": reachFt === undefined ? null : reachFt * FT },
  });
}

describe("#1301 cleanout equivalents (VPC/IPC 2021 708.1.6)", () => {
  it("a lavatory's removable trap serves the 90° bend in its trap arm; the check and the proposer agree", () => {
    const b = new TestBuilding();
    fixtureDrain(b, LAV, starter(LAV), 1.5, [{ x: 0, y: 0 }, { x: 4 * FT, y: 0 }, { x: 4 * FT, y: 4 * FT }], "LAV-1");
    expect(fixtureCleanoutEquivalent(b.head.elements, b.head.elements["fx-LAV-1"])).toBeNull();
    expect(reasons(b.head)).toEqual(["direction_change"]);
    expect(proposal(b.head).passes).toBe(false);
    verifyAccess(b, "LAV-1", "removable_trap", 4);
    expect(fixtureCleanoutEquivalent(b.head.elements, b.head.elements["fx-LAV-1"])).toMatchObject({ kind: "removable_trap", maxDrainIn: 2 });
    expect(reasons(b.head)).toEqual([]);
    expect(proposal(b.head)).toMatchObject({ ghosts: [], passes: true });
    expect(proposal(b.head).summary).toMatch(/1 required spot is already served/);

    // With equivalents not counted (a firm's stricter rule), the bend needs its cleanout.
    code(b, { codeBasis: "Virginia VPC 2021", cleanouts: { creditEquivalents: false } });
    expect(reasons(b.head)).toEqual(["direction_change"]);
    expectAgree(b);
  });

  it.each([
    [2, []],
    [3, ["direction_change"]],
  ] as const)("a 1-1/2\" sink trap serves drain piping one size larger, no more (708.1.5 Exception 1): a %s\" drain", (sizeIn, expected) => {
    const b = new TestBuilding();
    fixtureDrain(b, SINK, starter(SINK), 1.5, [{ x: 0, y: 0 }, { x: 4 * FT, y: 0 }], "SK-1", { sizeIn, points: [{ x: 8 * FT, y: 0 }, { x: 8 * FT, y: 4 * FT }] });
    verifyAccess(b, "SK-1", "removable_trap", 8);
    expect(fixtureCleanoutEquivalent(b.head.elements, b.head.elements["fx-SK-1"])).toMatchObject({ kind: "removable_trap", maxDrainIn: 2 });
    expect(reasons(b.head)).toEqual([...expected]);
    expectAgree(b);
  });

  it("a closet needs confirmed removal and first-turn access. Group turns from that bend, never from the closet", () => {
    const b = new TestBuilding();
    fixtureDrain(b, WC, starter(WC), 4, [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }, { x: 35 * FT, y: 10 * FT }, { x: 35 * FT, y: 30 * FT }], "WC-1");
    // Bends at 10, 20 and 45 ft. The first bend is within reach only after both confirmations.
    expect(reasons(b.head)).toEqual(["direction_change"]);
    verifyAccess(b, "WC-1", "integral_trap");
    expect(reasons(b.head)).toEqual(["direction_change"]);
    verifyAccess(b, "WC-1", "integral_trap", 9);
    expect(reasons(b.head)).toEqual(["direction_change"]);
    verifyAccess(b, "WC-1", "integral_trap", 10);
    expect(reasons(b.head)).toEqual([]);
    expect(proposal(b.head).passes).toBe(true);
    // The last turn is 35 ft past the first. Shortening the grouping interval leaves it outstanding.
    code(b, { cleanouts: { directionChangeRunFt: 34 } });
    expect(reasons(b.head)).toEqual(["direction_change"]);
    code(b, { cleanouts: { directionChangeRunFt: 40 } });
    verifyAccess(b, "WC-1", "unverified", 10);
    expect(reasons(b.head)).toEqual(["direction_change"]);
    expect(missingCleanoutFindings(b.head.elements, asElementId(SAN.id))[0]?.message).toMatch(/IPC 708\.1\.4/);
    expectAgree(b);
  });

  it("a bathtub's concealed trap serves nothing: the bend in its drain needs a cleanout", () => {
    const b = new TestBuilding();
    fixtureDrain(b, "t:tub", TUB, 1.5, [{ x: 0, y: 0 }, { x: 4 * FT, y: 0 }, { x: 4 * FT, y: 4 * FT }], "BT-1");
    expect(fixtureCleanoutEquivalent(b.head.elements, b.head.elements["fx-BT-1"])).toBeNull();
    expect(reasons(b.head)).toEqual(["direction_change"]);
    expectAgree(b);
  });

  it("a water closet never serves the building drain/sewer junction (708.1.3)", () => {
    const b = new TestBuilding();
    // The manhole's inlet faces west, 2 ft from its centre: 10 ft east of the closet.
    b.ok({ type: "place_part", partId: "mh-1", typeId: MANHOLE, partType: starter(MANHOLE), levelId: "lvl-1", position: { x: 12 * FT, y: 0 }, offsetMm: -2 * FT, rotationDeg: 0, mark: "MH-1" });
    b.ok({ type: "place_part", partId: "fx-WC-2", typeId: WC, partType: starter(WC), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "WC-2" });
    b.ok({ type: "route_run", idPrefix: "bd", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: -2 * FT, system: SAN, from: { kind: "part", partId: "fx-WC-2", connectorId: "w" }, points: [{ x: 0, y: 0 }, { x: 6 * FT, y: 0 }], to: { kind: "part", partId: "mh-1", connectorId: "in" } });
    verifyAccess(b, "WC-2", "integral_trap", 10);
    const found = missingCleanoutFindings(b.head.elements, asElementId(SAN.id));
    expect(found.map((f) => f.reason)).toEqual(["building_exit"]);
    expect(found[0]?.message).toMatch(/708\.1\.3; a water closet doesn't count there/);
    expectAgree(b);
  });
});

describe("708.1.4: one cleanout serves the changes of direction in the 40 ft after it", () => {
  it("two bends 20 ft apart want one cleanout; a third 45 ft past the first wants its own", () => {
    const b = new TestBuilding();
    // Bends 10, 30 and 55 ft along a 90 ft drain.
    b.ok({ type: "route_run", idPrefix: "run", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: -FT, system: SAN, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 20 * FT }, { x: 35 * FT, y: 20 * FT }, { x: 35 * FT, y: 45 * FT }, { x: 45 * FT, y: 45 * FT }] });
    expect(reasons(b.head)).toEqual(["direction_change", "direction_change"]);
    expectAgree(b);
  });
});

describe("#1303 the code edition decides the stack-base and upper-end spots", () => {
  it("reads the edition from the project's code basis", () => {
    expect(cleanoutEditionDefaults("Virginia VPC 2021")).toMatchObject({ requireAtStackBase: false, requireAtUpperEnd: false });
    expect(cleanoutEditionDefaults("IPC 2021")).toMatchObject({ requireAtStackBase: false, requireAtUpperEnd: false });
    expect(cleanoutEditionDefaults("IPC 2018")).toMatchObject({ requireAtStackBase: false, requireAtUpperEnd: false });
    expect(cleanoutEditionDefaults("IPC 2015")).toMatchObject({ requireAtStackBase: true, requireAtUpperEnd: false });
    expect(cleanoutEditionDefaults("UPC 2021")).toMatchObject({ requireAtStackBase: false, requireAtUpperEnd: true });
    expect(resolvePlumbingCodeRulesFromEntry({ name: "Project", sizingMode: "check", codeRules: { codeBasis: "IPC 2015", cleanouts: { requireAtStackBase: false } } } as never).cleanouts.requireAtStackBase).toBe(false);
  });

  it.each([
    ["Virginia VPC 2021", []],
    ["IPC 2015", ["stack_base"]],
    ["UPC 2021", ["upper_end"]],
  ] as const)("a 12 ft stack turning into a 30 ft drain under %s", (basis, expected) => {
    const b = new TestBuilding();
    code(b, { codeBasis: basis });
    b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 12 * FT, system: SAN, points: [{ x: 0, y: 0, elevationMm: 12 * FT }, { x: 0, y: 0, elevationMm: 0 }, { x: 30 * FT, y: 0, elevationMm: 0 }] });
    expect(reasons(b.head)).toEqual([...expected]);
    const found = missingCleanoutFindings(b.head.elements, asElementId(SAN.id));
    if (basis === "IPC 2015") expect(found[0]?.message).toMatch(/IPC 2015 708\.3\.4/);
    expectAgree(b);
  });

  it("leaves condensate drains out, and says so", () => {
    const b = new TestBuilding();
    b.ok({ type: "route_run", idPrefix: "cd", levelId: "lvl-1", domain: "pipe", size: PVC(1), elevationMm: -FT, system: CONDENSATE, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }] });
    const a = proposal(b.head);
    expect(a.ghosts).toEqual([]);
    expect(a.notes.join(" ")).toMatch(/Left out 1 condensate drain: the cleanout rules \(IPC 708\) are for sanitary and grease waste drains/);
    expect(missingCleanoutFindings(b.head.elements, asElementId(CONDENSATE.id))).toEqual([]);
  });
});

describe("cleanout access follows the connected drain", () => {
  it("a loose cleanout two feet from a tub bend cannot serve it, but an inserted one can", () => {
    const b = new TestBuilding();
    fixtureDrain(b, "t:tub", TUB, 1.5, [{ x: 0, y: 0 }, { x: 4 * FT, y: 0 }, { x: 4 * FT, y: 4 * FT }], "BT-1");
    const co = cleanoutInlineType(1.5, "pvc")!;
    b.ok({ type: "place_part", partId: "loose", typeId: co.typeId, partType: co.definition, levelId: "lvl-1", position: { x: 6 * FT, y: 0 }, offsetMm: -2 * FT, rotationDeg: 0, mark: "CO-17" });
    expect(reasons(b.head)).toEqual(["direction_change"]);
    expectAgree(b);
  });

  it("does not credit a loose part even when it blocks placement at the stack base", () => {
    const b = new TestBuilding();
    code(b, { codeBasis: "IPC 2015" });
    b.ok({ type: "route_run", idPrefix: "stack", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 12 * FT, system: SAN,
      points: [{ x: 0, y: 0, elevationMm: 12 * FT }, { x: 0, y: 0, elevationMm: 0 }, { x: 30 * FT, y: 0, elevationMm: 0 }] });
    const ghost = proposal(b.head).ghosts[0]!;
    expect(ghost.spot).toBe("stack_base");
    b.ok({ type: "place_part", partId: "loose", typeId: ghost.typeId, partType: ghost.partType, levelId: "lvl-1",
      position: ghost.position, offsetMm: ghost.heightMm, rotationDeg: 0, mark: "CO-18" });
    expect(reasons(b.head)).toEqual(["stack_base"]);
    const blocked = proposal(b.head);
    expect(blocked).toMatchObject({ passes: false, ghosts: [] });
    expect(blocked.notes.join(" ")).toMatch(/blocks placement/);
  });

  it.each([SAN.id, "other"])("an inserted cleanout cannot serve a separate line on %s", (id) => {
    const b = new TestBuilding();
    b.ok({ type: "route_run", idPrefix: "first", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -FT, system: SAN,
      points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 10 * FT }] });
    expect(reasons(b.head)).toEqual(["direction_change"]);
    expectAgree(b);
    b.ok({ type: "route_run", idPrefix: "second", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -FT, system: { ...SAN, id },
      points: [{ x: 0, y: -FT }, { x: 11 * FT, y: -FT }, { x: 11 * FT, y: 10 * FT }] });
    expect(missingCleanoutFindings(b.head.elements, asElementId(id)).map((f) => f.reason)).toEqual(["direction_change"]);
    const ids = elementsOfKind(b.head.elements, "run_segment").filter((s) => s.id.startsWith("second")).map((s) => s.id);
    expect(proposeCleanouts(b.head, { roomIds: ids })).toMatchObject({ passes: false });
  });
});

describe("IPC and VPC 2021 horizontal cleanouts (708.1.1, 708.1.4)", () => {
  function drain(points: [number, number][], rules?: Record<string, unknown>) {
    const b = new TestBuilding();
    if (rules) code(b, rules);
    b.ok({
      type: "route_run", idPrefix: "branch", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -FT,
      system: SAN, points: points.map(([x, y]) => ({ x: x * FT, y: y * FT })),
    });
    return b;
  }

  it.each(["IPC 2021", "Virginia VPC 2021", "2021 Virginia Plumbing Code"])("%s has a 100 ft boundary even at 3 inches", (codeBasis) => {
    // At the default ¼ inch per foot, 100 ft in plan exceeds 100 ft developed. Project the limits onto plan.
    for (const ft of [51, 100, 101]) {
      const b = drain([[0, 0], [ft / Math.hypot(1, 1 / 48), 0]], { codeBasis });
      expect(reasons(b.head)).toEqual(ft > 100 ? ["spacing"] : []);
      expectAgree(b);
    }
  });

  it.each(["IPC 2018 / local amendment 2021", "2021 UPC (compare IPC)", "Other Plumbing Code 2021"])(
    "does not infer IPC 2021 from a mixed or unrelated basis %s", (codeBasis) => {
      const b = drain([[0, 0], [51, 0]], { codeBasis });
      expect(reasons(b.head)).toContain("spacing");
      const finding = missingCleanoutFindings(b.head.elements, asElementId(SAN.id)).find((f) => f.reason === "spacing");
      expect(finding?.message).toContain("project spacing limit");
      expectAgree(b);
    },
  );

  it("does not add the two turns of a 45 degree offset, but flags the next 90", () => {
    const b = drain([[0, 0], [10, 0], [14, 4], [24, 4], [24, 14]]);
    expect(reasons(b.head)).toEqual(["direction_change"]);
    expect(proposal(b.head).ghosts.map((g) => g.segmentId)).toEqual(["branch-s3"]);
    expectAgree(b);
    const offset = drain([[0, 0], [10, 0], [14, 4], [24, 4]], { codeBasis: "VPC 2021" });
    expect(reasons(offset.head)).toEqual([]);
    expectAgree(offset);
  });

  it("keeps a project's cumulative turn and small drain overrides, including an explicit 45", () => {
    const b = drain([[0, 0], [10, 0], [14, 4], [24, 4]], { cleanouts: { maxDirectionChangeDeg: 45 } });
    expect(reasons(b.head)).toEqual(["direction_change"]);
    expect(missingCleanoutFindings(b.head.elements, asElementId(SAN.id))[0]?.message).toContain("project cumulative turn limit");
    const short = drain([[0, 0], [51, 0]], { cleanouts: { maxSpacingSmallDrainFt: 50 } });
    expect(reasons(short.head)).toEqual(["spacing"]);
    const other = drain([[0, 0], [51, 0]], { codeBasis: "IPC 2015" });
    expect(reasons(other.head)).toEqual(["spacing"]);
  });
});
