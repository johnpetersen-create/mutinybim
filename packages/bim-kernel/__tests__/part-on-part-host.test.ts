/**
 * @jest-environment node
 *
 * A part mounted on another part (`PartHost` kind `part`): a card reader on a
 * site bollard. It stands at an offset in the bollard's frame and follows
 * when the bollard moves, turns or rises; moved on its own it stays mounted
 * where it now is; with the bollard gone its host is reported missing.
 */
import { DEFAULT_SETTINGS, executeCommand, hostState, withUpgradePolicy, type Command, type ModelState, type PartInstance, type PartTypeDefinition } from "../src";
import { straightPiece, IN } from "./fixtures/j9-pieces";

const BOLLARD: PartTypeDefinition = {
  familyName: "Site Bollard",
  typeName: "150 dia x 1000",
  typeMark: "B-1",
  category: "generic",
  geometry: [{ kind: "box", center: [0, 0, 500], size: [150, 150, 1000] }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 75 }],
  connectors: [],
  typeParams: [],
  instanceParams: [],
  typeValues: {},
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
};

const READER: PartTypeDefinition = {
  familyName: "Card Reader",
  typeName: "Proximity",
  typeMark: "CR-1",
  category: "electrical_device",
  geometry: [{ kind: "box", center: [0, 20, 60], size: [80, 40, 120] }],
  symbol: [{ kind: "rect", center: [0, 20], size: [80, 40] }],
  connectors: [],
  typeParams: [],
  instanceParams: [],
  typeValues: {},
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
};

/** The reader 75 mm out from the bollard's centre (its face), 900 mm up it. */
const ON_BOLLARD = { kind: "part", elementId: "bol-1", at: { x: 0, y: 75 }, heightMm: 900 } as const;

function run(model: ModelState, command: Command, peers = true): ModelState {
  const r = withUpgradePolicy(() => peers, () => executeCommand(model, command));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

function refusal(model: ModelState, command: Command, peers = true): string {
  const r = withUpgradePolicy(() => peers, () => executeCommand(model, command));
  if (r.ok) throw new Error(`${command.type} was expected to refuse`);
  return r.error.message;
}

function site(): ModelState {
  let m: ModelState = { modelId: "part-on-part", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Site", elevationMm: 100 });
  m = run(m, { type: "save_part_types", types: [{ typeId: "pt-bollard", definition: BOLLARD }, { typeId: "pt-reader", definition: READER }] });
  m = run(m, { type: "place_part", partId: "bol-1", typeId: "pt-bollard", levelId: "L1", position: { x: 1000, y: 2000 }, offsetMm: 0, mark: "B-1" });
  return m;
}

const part = (m: ModelState, id: string) => m.elements[id] as PartInstance;

describe("a part mounted on another part", () => {
  it("place_part puts the reader on the bollard, at the offset in the bollard's frame", () => {
    const m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    expect(part(m, "cr-1")).toMatchObject({ position: { x: 1000, y: 2075 }, offsetMm: 900, rotationDeg: 0, host: ON_BOLLARD });
    expect(hostState(m, part(m, "cr-1"))).toMatchObject({ status: "seated", label: "Mounted on part B-1" });
  });

  it("refuses a curb on direct placement and accepts zero", () => {
    const place = { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, host: ON_BOLLARD } as const;
    const m = site();
    expect(refusal(m, { ...place, curbMm: 100 })).toMatch(/curb/);
    const placed = run(m, { ...place, curbMm: 0 });
    expect(hostState(placed, part(placed, "cr-1"))).toMatchObject({ status: "seated", gapMm: 0 });
  });

  it("requires clearing a previous curb when mounting on a part", () => {
    const m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, curbMm: 100 });
    const mount = { type: "set_part_host" as const, ids: ["cr-1"], host: ON_BOLLARD };
    expect(refusal(m, mount)).toMatch(/curb/);
    const mounted = run(m, { ...mount, curbMm: null });
    const reader = part(mounted, "cr-1");
    expect(reader).not.toHaveProperty("curbMm");
    expect(reader).toMatchObject({ position: { x: 1000, y: 2075 }, offsetMm: 900 });
    expect(hostState(mounted, reader)).toMatchObject({ status: "seated", topMm: 1000, gapMm: 0 });
    expect(refusal(mounted, { ...mount, seat: false, curbMm: 100 })).toMatch(/curb/);
  });

  it("follows when the bollard moves, turns and rises", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    m = run(m, { type: "move_elements", ids: ["bol-1"], delta: { x: 500, y: -250 }, dzMm: 150 });
    expect(part(m, "cr-1")).toMatchObject({ position: { x: 1500, y: 1825 }, offsetMm: 1050, rotationDeg: 0 });
    m = run(m, { type: "rotate_elements", ids: ["bol-1"], angleDeg: 90 });
    // The bollard's +Y face now looks west: the reader is 75 mm west of its centre and turned with it.
    expect(part(m, "cr-1")).toMatchObject({ position: { x: 1425, y: 1750 }, rotationDeg: 90 });
    expect(hostState(m, part(m, "cr-1")).status).toBe("seated");
  });

  it("copies the reader with its carrier even when selected first", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, host: ON_BOLLARD });
    m = run(m, { type: "copy_elements", ids: ["cr-1", "bol-1"], newIds: ["cr-2", "bol-2"], delta: { x: 2000, y: 0 } });
    expect(part(m, "cr-2").host).toEqual({ ...ON_BOLLARD, elementId: "bol-2" });
    m = run(m, { type: "move_elements", ids: ["bol-2"], delta: { x: 300, y: 100 } });
    expect(part(m, "cr-2").position).toEqual({ x: 3300, y: 2175 });
    expect(part(m, "cr-1").position).toEqual({ x: 1000, y: 2075 });
  });

  it("moved on its own, the reader stays mounted where it now is", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    m = run(m, { type: "move_elements", ids: ["cr-1"], delta: { x: 0, y: 25 } });
    expect(part(m, "cr-1").host).toEqual({ ...ON_BOLLARD, at: { x: 0, y: 100 } });
    m = run(m, { type: "move_elements", ids: ["bol-1"], delta: { x: 100, y: 0 } });
    expect(part(m, "cr-1").position).toEqual({ x: 1100, y: 2100 });
  });

  it("set_part_host mounts a free part on the bollard; deleting the bollard leaves its host missing", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1" });
    m = run(m, { type: "set_part_host", ids: ["cr-1"], host: ON_BOLLARD });
    expect(part(m, "cr-1")).toMatchObject({ position: { x: 1000, y: 2075 }, offsetMm: 900 });
    m = run(m, { type: "delete_elements", ids: ["bol-1"], policy: "disconnect" });
    expect(hostState(m, part(m, "cr-1"))).toMatchObject({ status: "missing", label: "Its host part bol-1 (deleted) is gone" });
  });

  it("follows a change to the carrier's level elevation while keeping its own level", () => {
    let m = run(site(), { type: "create_level", levelId: "L2", name: "Upper", elevationMm: 4000 });
    m = run(m, { type: "place_part", partId: "reader", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, host: ON_BOLLARD });
    m = run(m, { type: "set_part_level", ids: ["bol-1"], levelId: "L2" });
    expect(part(m, "reader").offsetMm).toBe(4800);
    m = run(m, { type: "update_level", levelId: "L2", elevationMm: 5000 });
    expect(part(m, "reader")).toMatchObject({ levelId: "L1", offsetMm: 5800, host: ON_BOLLARD });
    expect(hostState(m, part(m, "reader")).status).toBe("seated");
  });

  it("translates a straight run between two moving guests once, even along its axis", () => {
    let m = run(site(), { type: "save_part_types", types: [{ typeId: "pt-end", definition: straightPiece("Mounted end") }] });
    for (const [partId, x] of [["west", 0], ["east", 2000]] as const) {
      m = run(m, { type: "place_part", partId, typeId: "pt-end", levelId: "L1", position: { x: 0, y: 0 }, host: { ...ON_BOLLARD, at: { x, y: 75 } } });
    }
    m = run(m, {
      type: "route_run", idPrefix: "bridge", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 12 * IN },
      elevationMm: 900, system: { id: "sys-sa", kind: "supply_air" }, points: [],
      from: { kind: "part", partId: "west", connectorId: "b" }, to: { kind: "part", partId: "east", connectorId: "a" },
    });
    expect(m.elements["bridge-s1"]).toMatchObject({ start: { x: 1150 }, end: { x: 2850 } });
    m = run(m, { type: "move_elements", ids: ["bol-1"], delta: { x: 250, y: 0 } });
    expect(m.elements["bridge-s1"]).toMatchObject({ start: { x: 1400, y: 2075, z: 900 }, end: { x: 3100, y: 2075, z: 900 } });
    expect(part(m, "west").position.x).toBe(1250);
    expect(part(m, "east").position.x).toBe(3250);
  });

  it("refuses to mount an existing carrier and distinguishes live parts from line hosts", () => {
    let m = run(site(), { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    m = run(m, { type: "place_part", partId: "bol-2", typeId: "pt-bollard", levelId: "L1", position: { x: 3000, y: 0 }, mark: "B-2" });
    expect(refusal(m, { type: "set_part_host", ids: ["bol-1"], host: { ...ON_BOLLARD, elementId: "bol-2" } })).toContain("already carries CR-1");
    expect(refusal(m, { type: "set_part_host", ids: ["cr-1"], host: { kind: "element", elementId: "bol-1", stationMm: 0 } })).toContain('host kind "part"');
  });

  it("refuses a host that isn't a placed part, a chain of mounts, and an older model server", () => {
    let m = site();
    m = run(m, { type: "create_level", levelId: "L2", name: "Upper", elevationMm: 4000 });
    expect(refusal(m, { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, host: { ...ON_BOLLARD, elementId: "L2" } })).toMatch(/There is no placed part L2 to mount/);
    m = run(m, { type: "place_part", partId: "cr-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "CR-1", host: ON_BOLLARD });
    expect(refusal(m, { type: "place_part", partId: "pb-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "PB-1", host: { ...ON_BOLLARD, elementId: "cr-1" } })).toMatch(/PB-1 can't mount on CR-1: that part is itself mounted on bol-1\. Mount it on bol-1 instead/);
    expect(refusal(m, { type: "place_part", partId: "pb-1", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, mark: "PB-1", host: ON_BOLLARD }, false)).toMatch(/older version/);
  });
});

describe("mounting on a native point component", () => {
  const post: Command = { type: "create_element", kind: "component", elementId: "post", label: "Pedestal", levelId: "L1", baseOffsetMm: 100,
    placement: { kind: "point", position: { x: 1000, y: 2000 }, rotationDeg: 90 } };
  const host = { ...ON_BOLLARD, kind: "point_component", elementId: "post" } as const;
  const place = { type: "place_part", partId: "reader", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, host } as const;
  it("refuses an inherited or explicit curb on planned placement on a point component", () => {
    const free = run(run(site(), post), { type: "place_part", partId: "reader", typeId: "pt-reader", levelId: "L1", position: { x: 0, y: 0 }, curbMm: 100 });
    const planned = run(free, { type: "unplace_part", partId: "reader" });
    const mount = { type: "place_planned_part", partId: "reader", levelId: "L1", position: { x: 0, y: 0 }, host } as const;
    expect(refusal(planned, mount)).toMatch(/curb/);
    expect(refusal(planned, { ...mount, curbMm: 50 })).toMatch(/curb/);
    const placed = run(planned, { ...mount, curbMm: 0 });
    expect(part(placed, "reader")).toMatchObject({ offsetMm: 1000, host });
    expect(hostState(placed, part(placed, "reader"))).toMatchObject({ status: "seated", gapMm: 0 });
  });

  it("copies the mount in the rotated point component's frame", () => {
    let m = run(run(site(), post), place);
    m = run(m, { type: "copy_elements", ids: ["post", "reader"], newIds: ["post-2", "reader-2"], delta: { x: 2000, y: 0 } });
    expect(part(m, "reader-2").host).toEqual({ ...host, elementId: "post-2" });
    m = run(m, { type: "move_elements", ids: ["post-2"], delta: { x: 100, y: 0 } });
    expect(part(m, "reader-2").position).toEqual({ x: 3025, y: 2000 });
    expect(part(m, "reader").position).toEqual({ x: 925, y: 2000 });
  });

  it("uses the component frame and retains the mount kind after moving the reader", () => {
    let m = run(run(site(), post), place);
    expect(part(m, "reader")).toMatchObject({ position: { x: 925, y: 2000 }, offsetMm: 1000, rotationDeg: 90, host });
    m = run(m, { type: "move_elements", ids: ["reader"], delta: { x: 0, y: 50 } });
    m = run(m, { type: "move_elements", ids: ["post"], delta: { x: 100, y: 0 } });
    expect(part(m, "reader")).toMatchObject({ position: { x: 1025, y: 2050 }, host: { ...host, at: { x: 50, y: 75 } } });
    expect(hostState(m, part(m, "reader"))).toMatchObject({ status: "seated", label: "Mounted on component Pedestal" });
  });

  it("follows the final anchored position of the post when its column moves", () => {
    let m = run(site(), { type: "create_element", kind: "column", elementId: "col", levelId: "L1", placement: { kind: "point", position: { x: 1000, y: 2000 } } });
    m = run(run(m, post), { type: "set_element_anchor", elementId: "post", anchor: { kind: "element", id: "col" } });
    m = run(run(m, place), { type: "move_elements", ids: ["col"], delta: { x: 250, y: -100 } });
    expect(m.elements.post).toMatchObject({ position: { x: 1250, y: 1900 } });
    expect(part(m, "reader")).toMatchObject({ position: { x: 1175, y: 1900 }, host });
    expect(hostState(m, part(m, "reader")).status).toBe("seated");
  });

  it("tracks a point component on a different level when that level rises", () => {
    let m = run(site(), { type: "create_level", levelId: "L2", name: "Upper", elevationMm: 4000 });
    m = run(run(m, { ...post, levelId: "L2" }), place);
    m = run(m, { type: "update_level", levelId: "L2", elevationMm: 5000 });
    expect(part(m, "reader")).toMatchObject({ levelId: "L1", offsetMm: 5900, host });
    expect(hostState(m, part(m, "reader")).status).toBe("seated");
  });

  it("guides a misplaced line or slab reference to a point mount on an existing device", () => {
    const m = run(run(site(), post), { ...place, host: ON_BOLLARD });
    for (const wrong of [{ kind: "element", elementId: "post", stationMm: 0 }, { kind: "slab", elementId: "post" }] as const) {
      expect(refusal(m, { type: "set_part_host", ids: ["reader"], host: wrong })).toContain('"point_component"');
    }
    const mounted = run(m, { type: "set_part_host", ids: ["reader"], host });
    expect(part(mounted, "reader")).toMatchObject({ host, position: { x: 925, y: 2000 }, offsetMm: 1000 });
  });

  it("requires a point component and the distinct protocol feature", () => {
    const m = run(site(), post);
    expect(refusal(m, { ...place, host: { ...host, elementId: "bol-1" } })).toMatch(/point component/i);
    const result = withUpgradePolicy((feature) => feature !== "parts:point_component_host", () => executeCommand(m, place));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/updated server/i);
  });
});
