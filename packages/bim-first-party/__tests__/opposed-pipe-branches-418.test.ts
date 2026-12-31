/**
 * @jest-environment node
 *
 * #418: two pipe branches leaving opposite sides of a main at one point share
 * the fitting made for it, on every service that has one, in either order.
 * #1176 covered drains, vents and the water materials with a typed tee.
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  familyMismatch,
  fittingFamily,
  canonicalJson,
  planCommit,
  readModelSnapshot,
  validateModel,
  type Changeset,
  type Command,
  type CommandRequest,
  type ModelState,
  type PipeMaterial,
  type RunFitting,
  type RunSegment,
  type SystemKind,
  withUpgradePolicy,
} from "@permitzip/bim-kernel";
import { pipeSystemReportOf } from "@permitzip/bim-pack-plumbing";
import { installFirstPartyAddOns } from "../src";
import { readTree } from "../src/fp-schedule";

installFirstPartyAddOns();

const IN = 25.4;
const NOW = () => "2026-12-30T00:00:00.000Z";
type Pt = { x: number; y: number };

class Model {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(readonly kind: SystemKind, readonly material: PipeMaterial, mainIn = 4) {
    this.head = { modelId: "m-418", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    this.ok({ type: "create_level", levelId: "l", name: "Level 1", elevationMm: 0 });
    this.ok(this.route("m", mainIn, [{ x: 0, y: 0 }, { x: 6000, y: 0 }]));
  }
  route(idPrefix: string, inches: number, points: Pt[]): Command {
    const branch = idPrefix !== "m";
    return { type: "route_run", idPrefix, levelId: "l", domain: "pipe", system: { id: "s", kind: this.kind, name: "S" }, size: { shape: "pipe", nominalMm: inches * IN, material: this.material }, elevationMm: 2000, points, ...(branch ? { from: { kind: "run_branch", segmentId: "m-s1" } } : { capEnd: true }) };
  }
  /** A 1.5 m branch square to the main at `x`; side 1 is north. */
  branch(id: string, inches: number, side: 1 | -1, x = 3000): Command {
    return this.route(id, inches, [{ x, y: 0 }, { x, y: side * 1500 }]);
  }
  /** Commit, or return the refusal's message. */
  run(command: Command): string | null {
    const base = this.head.revision;
    const req: CommandRequest = { idempotencyKey: `k-${this.log.length}-${command.type}`, baseRevision: base, actor: { id: "e", name: "E", kind: "human" }, command, clientSessionId: "c" };
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, this.log.filter((cs) => cs.revision > base), req, NOW, this.log));
    if (!d.ok) return d.error.message;
    expect(canonicalJson(applyChangeset(this.head, d.changeset))).toBe(canonicalJson(d.model));
    this.head = d.model;
    this.log.push(d.changeset);
    return null;
  }
  ok(command: Command): number {
    const why = this.run(command);
    if (why) throw new Error(`expected ${command.type} to commit: ${why}`);
    return this.head.revision;
  }
  seg(id: string): RunSegment {
    const s = this.head.elements[id];
    if (s?.kind !== "run_segment") throw new Error(`${id} is not a pipe`);
    return s;
  }
  /** The one fitting on the main. */
  joint(): RunFitting {
    const [id, ...rest] = this.seg("m-s1").branches;
    const f = id ? this.head.elements[id] : undefined;
    if (rest.length > 0 || f?.kind !== "run_fitting") throw new Error("expected one fitting on the main");
    return f;
  }
}

/** All four ways out of the cross: the main straight through it, and each branch at its own opening, linked both ways. */
function expectFourWays(m: Model, north: string, south: string): void {
  const f = m.joint();
  const main = m.seg("m-s1");
  expect(f.host?.segmentId).toBe("m-s1");
  // Within a millimetre: a drain's station is measured along its slope.
  expect(Math.abs((f.host?.s ?? 0) - 3000)).toBeLessThan(1);
  expect([main.start.x, main.end.x]).toEqual([0, 6000]);
  expect(f.ports).toHaveLength(2);
  for (const [id, y] of [[north, 1], [south, -1]] as const) {
    const branch = m.seg(id);
    const port = f.ports.find((p) => p.link?.elementId === id);
    expect(port?.link).toEqual({ elementId: id, port: "start" });
    expect(branch.links.start).toEqual({ elementId: f.id, port: port?.id });
    expect(port?.direction.y).toBeCloseTo(y, 6);
    expect(port?.position).toEqual(branch.start);
    expect(port?.size).toEqual(branch.size);
  }
  expect(validateModel(m.head)).toEqual([]);
}

describe("#418 opposed pipe branches at one point on a main", () => {
  it.each<[SystemKind, PipeMaterial, string]>([
    ["natural_gas", "black_steel", "pipe.gas.cross"],
    ["fire_protection_wet", "black_steel", "pipe.cross"],
    ["fire_protection_dry", "galvanized", "pipe.cross"],
    ["civil.fire_water", "pvc", "pipe.cross"],
    ["domestic_cold_water", "pvc", "pipe.cross"],
    // Already covered by #1176, unchanged.
    ["domestic_cold_water", "copper", "pipe.water.cross"],
    ["sanitary", "pvc", "dwv.double_combo_wye_eighth"],
    ["vent", "pvc", "dwv.double_vent_tee"],
  ])("%s in %s shares one %s, whichever side is routed first", (kind, material, family) => {
    for (const [first, second] of [[1, -1], [-1, 1]] as const) {
      const m = new Model(kind, material);
      m.ok(m.branch("a", 2, first));
      m.ok(m.branch("b", 2, second));
      expect(m.joint().family).toBe(family);
      expectFourWays(m, first === 1 ? "a-s1" : "b-s1", first === 1 ? "b-s1" : "a-s1");
    }
  });

  it("keeps unequal branch sizes at their own openings, in both orders", () => {
    for (const small of ["a", "b"] as const) {
      const m = new Model("fire_protection_wet", "black_steel");
      m.ok(m.branch("a", small === "a" ? 1 : 2, 1));
      m.ok(m.branch("b", small === "b" ? 1 : 2, -1));
      expectFourWays(m, "a-s1", "b-s1");
    }
  });

  it("undo puts the tee back, redo the cross, and a save and reopen keeps it", () => {
    const m = new Model("natural_gas", "black_steel");
    m.ok(m.branch("a", 1, 1));
    const single = canonicalJson(m.head.elements);
    const added = m.ok(m.branch("b", 1, -1));
    const crossed = m.joint();
    const undone = m.ok({ type: "undo", revision: added });
    expect(m.joint().family).toBe("pipe.gas.tee");
    expect(m.head.elements["b-s1"]).toBeUndefined();
    expect(Object.keys(m.head.elements).sort()).toEqual(Object.keys(JSON.parse(single) as object).sort());
    expect(validateModel(m.head)).toEqual([]);
    m.ok({ type: "undo", revision: undone });
    expect(m.joint()).toMatchObject({ id: crossed.id, family: "pipe.gas.cross", ports: crossed.ports });
    const reopened = readModelSnapshot(JSON.stringify(m.head), "m-418");
    expect(canonicalJson(reopened)).toBe(canonicalJson(m.head));
  });

  it("deleting one branch leaves the tee the other needs", () => {
    const m = new Model("fire_protection_wet", "black_steel");
    m.ok(m.branch("a", 2, 1));
    m.ok(m.branch("b", 2, -1));
    m.ok({ type: "delete_elements", ids: ["a-s1"], policy: "disconnect" });
    expect(m.joint()).toMatchObject({ family: "pipe.tee", ports: [{ id: "branch", link: { elementId: "b-s1", port: "start" } }] });
    expect(validateModel(m.head)).toEqual([]);
  });

  it.each<[string, SystemKind, PipeMaterial, (m: Model) => Command, RegExp]>([
    ["the same side", "natural_gas", "black_steel", (m) => m.route("b", 2, [{ x: 3000, y: 0 }, { x: 3000, y: 900 }]), /overlap/],
    ["opposite, 30 mm along", "natural_gas", "black_steel", (m) => m.branch("b", 2, -1, 3030), /overlap.*bring both branches into it at the same point.*one cross, threaded takes both/],
    ["a branch larger than the main", "natural_gas", "black_steel", (m) => m.branch("b", 6, -1), /./],
    ["refrigerant, which has no cross here", "refrigerant", "copper", (m) => m.branch("b", 2, -1), /no cross is set up for this system's service; move one branch along the run/],
    ["a steam main", "mechanical.steam_supply", "black_steel", (m) => m.branch("b", 2, -1), /no cross is set up/],
    ["CSST, which has no cross", "natural_gas", "csst", (m) => m.branch("b", 2, -1), /no double csst tee is made/],
  ])("refuses %s and leaves nothing behind", (_what, kind, material, second, why) => {
    const m = new Model(kind, material);
    m.ok(m.branch("a", 2, 1));
    const before = m.head;
    expect(m.run(second(m))).toMatch(why);
    expect(m.head).toBe(before);
    expect(m.joint().ports).toHaveLength(1);
  });

  it("never suggests a cross where the service has none", () => {
    const m = new Model("refrigerant", "copper");
    m.ok(m.branch("a", 2, 1));
    const why = m.run(m.branch("b", 2, -1, 3030));
    expect(why).toMatch(/overlap/);
    expect(why).not.toMatch(/cross/);
  });

  it("a manual cross choice cannot admit water pipe materials on a fuel gas system", () => {
    const generic = fittingFamily("pipe.cross");
    const threaded = fittingFamily("pipe.gas.cross");
    if (!generic || !threaded) throw new Error("missing cross family");
    const fit = (material: PipeMaterial) => ({
      fittingType: "tee", domain: "pipe", systemKind: "natural_gas",
      sizes: [{ shape: "pipe", nominalMm: 2 * IN, material }],
    } as const);
    expect(familyMismatch(generic, fit("pvc"))).toMatch(/fuel gas/i);
    expect(familyMismatch(threaded, fit("pvc"))).toMatch(/pvc/i);
    expect(familyMismatch(threaded, fit("black_steel"))).toBeNull();
  });

  it("refuses a drain a cross, even when its tee was changed to the generic one", () => {
    const m = new Model("sanitary", "pvc");
    m.ok(m.branch("a", 2, 1));
    expect(m.run({ ...m.branch("b", 2, -1), fittings: { drain_branch_hh: { family: "pipe.cross" } } } as Command)).toMatch(/not a double/i);
  });

  it("a cross longer than the tee it replaces has to fit the main too", () => {
    // The valve clears the 1 in. tee, and not the cross a 3 in. branch makes of it.
    const m = new Model("natural_gas", "black_steel");
    m.ok(m.branch("a", 1, 1));
    m.ok({ type: "place_run_accessory", accessoryId: "v", segmentId: "m-s1", atMm: 3185, family: "pipe.gas.cock" });
    const before = m.head;
    expect(m.run(m.branch("b", 3, -1))).toMatch(/overlap/);
    expect(m.head).toBe(before);
  });

  it("refuses a pair with too little straight pipe before the end of the main, in words", () => {
    const m = new Model("natural_gas", "black_steel");
    for (const side of [1, -1] as const) expect(m.run(m.branch(`x${side}`, 2, side, 20))).toMatch(/needs .* of straight|end of|too close/i);
    expect(m.seg("m-s1").branches).toEqual([]);
  });
});

describe("#418 what reads a cross", () => {
  /** Branch losses on the main's fitting(s), by opening, with 200 MBH north through 1-1/2 in. and 40 south through 3/4 in. */
  const lossesOf = (sides: readonly ("n" | "s")[]) => {
    const m = new Model("natural_gas", "black_steel", 2);
    for (const side of sides) {
      m.ok(m.branch(side, side === "n" ? 1.5 : 0.75, side === "n" ? 1 : -1));
      m.ok({ type: "create_load_point", points: [{ hostId: `${side}-s1`, port: "end", values: { mbh: side === "n" ? 200 : 40 }, mark: side }] });
    }
    const report = pipeSystemReportOf(m.head.elements, "s");
    const fit = report?.kind === "gas" ? report.fittings.find((f) => f.elementId === m.joint().id) : undefined;
    return (fit?.paths ?? []).filter((x) => x.role === "branch").map((x) => x.loss);
  };

  it("each side loses gas pressure for its own flow through its own opening, as it would on a tee", () => {
    const [north] = lossesOf(["n"]);
    const [south] = lossesOf(["s"]);
    expect(north).toBeGreaterThan(0);
    expect(lossesOf(["n", "s"])).toEqual([north, south]);
    expect(lossesOf(["s", "n"])).toEqual([south, north]);
  });

  it("the wet tree study says it can't read a cross rather than leaving a side out", () => {
    const m = new Model("fire_protection_wet", "black_steel");
    m.ok(m.branch("a", 2, 1));
    m.ok(m.branch("b", 2, -1));
    m.ok({ type: "set_system_design", systemId: "s", design: { pipe: { hazenC: 120, frictionMethod: "hazen_williams" } } });
    expect(() => readTree(m.head, "s")).toThrow(/cross/);
  });
});
