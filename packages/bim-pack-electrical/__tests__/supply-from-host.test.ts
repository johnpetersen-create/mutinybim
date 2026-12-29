/**
 * @jest-environment node
 *
 * Idea #242, first step: a part names the part it hangs on as its supply. Two
 * heads mounted on a powered track rail (`host.kind === "part"`, idea #240)
 * with `electrical.supply_from_host` take the rail's circuit: they are not
 * loads on no circuit, and their load counts on the rail's circuit and panel.
 * Synthetic fixture: the reference building's panel L1.
 */
import { resolveField, withUpgradePolicy, type Changeset, type Command } from "@permitzip/bim-kernel";
import { CONNECTED_LOAD_ONLY, ELECTRICAL_SCRIPT_READS, ElectricalLoadEngine, loadScenarios, outageFrom, standbyReport, circuitThroughHost, electricalCheck, uncircuitedLoads, SUPPLY_FROM_HOST_KEY, type ElectricalNodeReport } from "@permitzip/bim-pack-electrical";
import { ELECTRICAL_FIELD_PROVIDER } from "../src/fields/providers/electrical";
import { Building, TYPES, referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const ALL = () => true;

function head(b: Building, id: string, at: number, supplied: boolean): Changeset {
  return withUpgradePolicy(ALL, () => b.ok({
    type: "place_part", partId: id, typeId: "type-light", levelId: "lvl-1", position: { x: 0, y: 0 }, mark: id.toUpperCase(),
    values: { voltage: 120, load_va: 50, ...(supplied ? { [SUPPLY_FROM_HOST_KEY]: true } : {}) },
    host: { kind: "part", elementId: "rail", at: { x: at, y: 0 }, heightMm: -50 },
  } as Command));
}

function railWithHeads(supplied: boolean): Building {
  const b = referenceDistribution();
  // The rail is the circuited part: a 120 V track with no load of its own.
  b.ok({ type: "place_part", partId: "rail", typeId: "type-light", ...(b.head.elements["type-light"] ? {} : { partType: TYPES.light }), levelId: "lvl-1", position: { x: 20_000, y: 5_000 }, mark: "TR-1", values: { voltage: 120, load_va: 0 } } as Command);
  b.ok({ type: "create_service_link", linkId: "c-track", sourceId: "l1", positions: [21], members: [{ elementId: "rail" }], description: "Gallery track" });
  head(b, "hd-1", -600, supplied);
  head(b, "hd-2", 600, supplied);
  return b;
}

function report(engine: ElectricalLoadEngine, b: Building): ElectricalNodeReport {
  const r = engine.report(b.head, "l1");
  if (!r) throw new Error("no report for L1");
  return r;
}

describe("a part takes its circuit from the part it hangs on (idea #242)", () => {
  it("two heads on a circuited rail are on the rail's circuit, not on no circuit, and their load counts there", () => {
    const b = railWithHeads(true);
    expect(uncircuitedLoads(b.head).map((o) => o.id)).not.toContain("hd-1");
    expect(uncircuitedLoads(b.head).map((o) => o.id)).not.toContain("hd-2");
    const hd1 = b.el("hd-1");
    if (hd1.kind !== "part") throw new Error("hd-1 is not a part");
    expect(circuitThroughHost(b.head.elements, hd1)?.id).toBe("c-track");
    // Tags and schedules must agree with the panel, even without a direct service link on the head.
    expect(resolveField(b.head.elements, "hd-1", "circuit.number").text).toBe("21");
    expect(resolveField(b.head.elements, "hd-1", "panel.name").text).toBe("L1");
    expect(resolveField(b.head.elements, "hd-1", "load_va").value).toBe(50);

    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const track = report(engine, b).links.find((l) => l.linkId === "c-track");
    expect(track?.members.map((m) => [m.elementId, m.va, m.throughHost ?? null])).toEqual([
      ["rail", 0, null],
      ["hd-1", 50, "rail"],
      ["hd-2", 50, "rail"],
    ]);
    expect(track?.inventory.va).toBeCloseTo(100, 6);
    const scenarios = loadScenarios(b.head, "l1", [
      { name: "Gallery", basis: "Both heads", coincidence: 1, circuits: ["c-track"] },
    ]);
    expect(scenarios).toMatchObject({ largest: "Gallery", rows: [{ connectedVa: 100, simultaneousVa: 100, unresolved: [] }] });
    // A fresh engine (no cache) agrees.
    expect(report(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b).links.find((l) => l.linkId === "c-track")?.inventory.va).toBeCloseTo(100, 6);
  });

  it("loses the rail and the two loads on its breaker, including on a feeder outage, but not a separately wired fixture", () => {
    const b = railWithHeads(true);
    head(b, "hd-3", 0, true);
    b.ok({ type: "create_service_link", linkId: "independent", sourceId: "l1", positions: [23], members: [{ elementId: "hd-3" }] });
    const elements = b.head.elements;
    for (const id of ["c-track", "f-t1"]) {
      const r = outageFrom(elements, { linkId: b.el(id).id });
      expect(r?.lost.filter(p => p.via === "L1-21").map(p => p.id)).toEqual(["rail", "hd-1", "hd-2"]);
      expect(r?.lost.filter(p => p.id === "hd-3")).toHaveLength(id === "c-track" ? 0 : 1);
    }
    const summary = ELECTRICAL_FIELD_PROVIDER.fields?.find(f => f.path === "outage.summary");
    expect(summary?.read?.(b.el("c-track"), { elements })).toContain("3 loads lost");
    expect(summary?.deps?.elementKinds).toContain("level");
  });

  it("keeps a mounted battery light on and traces the other light to the declared standby source through the rail", () => {
    const b = railWithHeads(true);
    const [panel, one, two] = [b.el("l1"), b.el("hd-1"), b.el("hd-2")];
    if (panel?.kind !== "part" || one?.kind !== "part" || two?.kind !== "part") throw new Error("Missing panel or head");
    const elements = {
      ...b.head.elements,
      l1: { ...panel, values: { ...panel.values, "electrical.standby_role": "ups" } },
      "hd-1": { ...one, values: { ...one.values, "electrical.egress_fixture": true } },
      "hd-2": { ...two, values: { ...two.values, "electrical.emergency_mode": "battery_pack" } },
    };
    const outage = outageFrom(elements, { linkId: b.el("c-track").id });
    expect(outage?.lost.map(p => p.id)).toEqual(["rail", "hd-1"]);
    expect(outage?.held).toEqual([expect.objectContaining({ id: "hd-2", via: "L1-21", note: expect.stringContaining("battery") })]);
    const backup = standbyReport(elements, panel.id);
    expect(backup.backedUp?.loads.map(p => p.id)).toEqual(["rail", "hd-1"]);
    expect(backup.backedUp?.alsoServed.map(p => p.id)).toEqual(["hd-2"]);
    expect(backup.lifeSafety).toEqual({ traced: 1, onOwnBattery: 1, findings: [] });
    const summary = ELECTRICAL_FIELD_PROVIDER.fields?.find(f => f.path === "standby.summary");
    expect(summary?.read?.(b.el("c-track"), { elements })).toContain("1 traced, 1 on battery, 0 untraced");
    const ordinary = standbyReport({ ...elements, l1: panel }, null);
    expect(ordinary.lifeSafety.findings).toEqual([expect.objectContaining({ id: "hd-1", says: expect.stringContaining("L1-21") })]);
  });

  it("excludes demolished heads and stops at a removed feed or source, including undo", () => {
    const b = railWithHeads(true);
    const run = (cmd: Command) => withUpgradePolicy(ALL, () => b.ok(cmd));
    run({ type: "set_element_values", elementIds: ["l1"], values: { "electrical.standby_role": "ups" } });
    run({ type: "set_element_values", elementIds: ["hd-1"], values: { "electrical.egress_fixture": true } });
    run({ type: "set_element_values", elementIds: ["hd-2"], values: { "electrical.emergency_mode": "battery_pack" } });
    const check = (removed?: string) => {
      const disconnected = removed === "l1" || removed === "c-track";
      const elements = b.head.elements;
      const outage = outageFrom(elements, { linkId: b.el("c-track").id });
      const backup = standbyReport(elements, b.el("l1").id);
      if (disconnected) {
        const read = ELECTRICAL_SCRIPT_READS.find(r => r.id === "electrical.outage");
        const target = removed === "l1" ? { panel: removed } : { breaker: removed };
        expect(read?.run(b.head, target)).toEqual({ refused: expect.stringContaining("demolished") });
      }
      const lost = disconnected ? [] : removed === "hd-1" ? ["rail"] : ["rail", "hd-1"];
      const held = disconnected || removed === "hd-2" ? [] : ["hd-2"];
      expect(outage?.lost.map(p => p.id) ?? []).toEqual(lost);
      expect(outage?.held.map(p => p.id) ?? []).toEqual(held);
      expect(backup.backedUp?.loads.map(p => p.id) ?? []).toEqual(lost);
      expect(backup.backedUp?.alsoServed.map(p => p.id) ?? []).toEqual(held);
      expect(backup.lifeSafety.traced).toBe(disconnected || removed === "hd-1" ? 0 : 1);
      expect(backup.lifeSafety.onOwnBattery).toBe(removed === "hd-2" ? 0 : 1);
      expect(backup.lifeSafety.findings.map(f => f.id)).toEqual(disconnected ? ["hd-1"] : []);
    };
    const ids = ["hd-1", "hd-2", "c-track", "l1"];
    run({ type: "set_element_phases", ids, phaseCreated: "phase-existing" });
    check();
    for (const id of ids) {
      const demo = run({ type: "demolish_elements", ids: [id], phaseId: "phase-new" });
      check(id);
      run({ type: "undo", revision: demo.revision });
      check();
    }
  });

  it("counts the same 50 VA only once when a provisional head load names another panel", () => {
    const b = railWithHeads(true);
    b.ok({ type: "create_load", loads: [{ id: "estimate", anchor: { kind: "part", partId: "hd-1" }, values: { va: 50 }, servedBy: "h1" }] } as Command);
    const cached = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const check = (track: number, estimate: number) => {
      for (const engine of [cached, new ElectricalLoadEngine(CONNECTED_LOAD_ONLY)]) {
        expect(report(engine, b).connectedVa).toBe(track);
        expect(engine.report(b.head, "h1")?.connectedVa).toBe(estimate);
      }
    };
    check(100, 0);
    const removed = withUpgradePolicy(ALL, () => b.ok({ type: "delete_elements", ids: ["c-track"], policy: "disconnect" }));
    cached.advance(b.head, [...removed.elements.map((el) => el.id), "c-track"]);
    check(0, 50);
    const restored = withUpgradePolicy(ALL, () => b.ok({ type: "undo", revision: removed.revision }));
    cached.advance(b.head, restored.elements.map((el) => el.id));
    check(100, 0);
  });

  it("keeps unknown carrier VA incomplete until the rail explicitly declares zero", () => {
    const b = referenceDistribution();
    b.place("rail", "light", { voltage: 120 });
    b.ok({ type: "create_service_link", linkId: "c-track", sourceId: "l1", positions: [21], members: [{ elementId: "rail" }] });
    head(b, "hd-1", 0, true);
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    expect(report(engine, b).links[0]).toMatchObject({ incomplete: true, inventory: { va: 50 } });
    expect(report(engine, b).capacity.headroomA).toBeNull();
    b.ok({ type: "set_parameters", id: "rail", scope: "instance", values: { load_va: 0 } });
    expect(report(engine, b).links[0]?.incomplete).toBeUndefined();
    expect(report(engine, b).connectedVa).toBe(50);
  });

  it("keeps the carrier and head nameplate limits on the same breaker", () => {
    const b = railWithHeads(true);
    b.ok({ type: "edit_service_link", linkId: "c-track", electrical: { ratingA: 20 } });
    for (const id of ["rail", "hd-1"]) {
      withUpgradePolicy(ALL, () => b.ok({ type: "set_parameters", id, scope: "instance", values: { mocp: 15 } }));
    }
    const issues = report(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b).findings.filter((f) => f.kind === "equipment_protection");
    expect(issues).toHaveLength(2);
    for (const id of ["rail", "hd-1"]) {
      expect(issues).toContainEqual(expect.objectContaining({ severity: "error", elementIds: expect.arrayContaining(["c-track", id]) }));
    }
  });

  it("leaves a head with two power inputs uncircuited instead of choosing the first", () => {
    const b = railWithHeads(true);
    const port = TYPES.light.connectors[0]!;
    withUpgradePolicy(ALL, () => b.ok({
      type: "place_part", partId: "dual", typeId: "dual-head", levelId: "lvl-1", position: { x: 0, y: 0 },
      values: { voltage: 120, [SUPPLY_FROM_HOST_KEY]: true },
      host: { kind: "part", elementId: "rail", at: { x: 0, y: 0 }, heightMm: -50 },
      partType: { ...TYPES.light, typeName: "Dual head", connectors: [{ ...port, flow: 50 }, { ...port, id: "aux", flow: 75 }] },
    }));
    const dual = b.el("dual");
    if (dual.kind !== "part") throw new Error("Missing head");
    expect(circuitThroughHost(b.head.elements, dual)).toBeNull();
    expect(uncircuitedLoads(b.head).map((o) => o.id)).toContain("dual");
    expect(report(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b).connectedVa).toBe(100);
  });

  it("does not charge both branches when the host has two independent feeds", () => {
    const b = referenceDistribution();
    const port = TYPES.light.connectors[0]!;
    b.ok({ type: "place_part", partId: "rail", typeId: "dual-rail", levelId: "lvl-1",
      position: { x: 20000, y: 5000 }, mark: "TR-1", values: { voltage: 120, load_va: 0 },
      partType: { ...TYPES.light, typeName: "Dual rail", connectors: [port, { ...port, id: "aux" }] },
    });
    for (const [connector, slot] of [["power", 21], ["aux", 23]] as const) {
      b.ok({ type: "create_service_link", linkId: "rail-" + connector, sourceId: "l1", positions: [slot], members: [{ elementId: "rail", connector }] });
    }
    b.place("seed-light", "light", { voltage: 120, load_va: 0 });
    head(b, "hd-1", 0, true);
    expect(uncircuitedLoads(b.head).map(o => o.id)).toContain("hd-1");
    const branches = report(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b).links.filter(l => l.linkId.startsWith("rail-"));
    expect(branches.map(l => l.inventory.va)).toEqual([0, 0]);
    expect(outageFrom(b.head.elements, { partId: b.el("l1").id })?.lost.map(p => p.id)).not.toContain("hd-1");
  });

  it("keeps an unseated fixture off the assigned rail until it is seated, including undo", () => {
    const b = railWithHeads(true);
    const cached = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const check = (seated: boolean) => {
      const head = b.el("hd-1");
      if (head.kind !== "part") throw new Error("Missing head");
      expect(circuitThroughHost(b.head.elements, head)?.id ?? null).toBe(seated ? "c-track" : null);
      expect(uncircuitedLoads(b.head).some((p) => p.id === head.id)).toBe(!seated);
      expect(outageFrom(b.head.elements, { linkId: b.el("c-track").id })?.lost.some(p => p.id === head.id)).toBe(seated);
      for (const engine of [cached, new ElectricalLoadEngine(CONNECTED_LOAD_ONLY)]) {
        expect(report(engine, b).links.find((l) => l.linkId === "c-track")?.inventory.va).toBe(seated ? 100 : 50);
      }
    };
    check(true);
    for (const [x, heightMm] of [[-300, -50], [-600, -100]] as const) {
      const change = withUpgradePolicy(ALL, () => b.ok({ type: "set_part_host", ids: ["hd-1"], seat: false,
        host: { kind: "part", elementId: "rail", at: { x, y: 0 }, heightMm } }));
      cached.advance(b.head, change.elements.map((e) => e.id));
      check(false);
      const undo = withUpgradePolicy(ALL, () => b.ok({ type: "undo", revision: change.revision }));
      cached.advance(b.head, undo.elements.map((e) => e.id));
      check(true);
    }
  });

  it("rechecks both the rail and a provisional load when only the fixture level changes elevation", () => {
    const b = railWithHeads(true);
    b.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 3000 });
    b.ok({ type: "create_load", loads: [{ id: "estimate", anchor: { kind: "part", partId: "hd-1" }, values: { va: 50 }, servedBy: "h1" }] } as Command);
    const level = b.el("lvl-2");
    const fixture = b.el("hd-1");
    if (level.kind !== "level" || fixture.kind !== "part") throw new Error("Missing test fixture");
    const mounted = { ...fixture, levelId: level.id, offsetMm: fixture.offsetMm - level.elevationMm };
    const cached = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    for (const elevationMm of [3000, 3100, 3000]) {
      const model = { ...b.head, elements: { ...b.head.elements, [fixture.id]: mounted, [level.id]: { ...level, elevationMm } } };
      cached.advance(model, [level.id]);
      expect(cached.report(model, "l1")?.connectedVa).toBe(elevationMm === 3000 ? 100 : 50);
      expect(cached.report(model, "h1")?.connectedVa).toBe(elevationMm === 3000 ? 0 : 50);
    }
  });

  it("stops supplying live heads when only the rail is demolished and restores them on undo", () => {
    const b = railWithHeads(true);
    withUpgradePolicy(ALL, () => b.ok({ type: "set_element_phases", ids: ["rail"], phaseCreated: "phase-existing" }));
    const cached = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const check = (supplied: boolean) => {
      const open = uncircuitedLoads(b.head).map((o) => o.id);
      for (const id of ["hd-1", "hd-2"]) {
        const part = b.el(id);
        if (part.kind !== "part") throw new Error("Missing head");
        expect(part.phaseDemolished).toBeUndefined();
        expect(circuitThroughHost(b.head.elements, part)?.id ?? null).toBe(supplied ? "c-track" : null);
        expect(open.includes(part.id)).toBe(!supplied);
      }
      for (const engine of [cached, new ElectricalLoadEngine(CONNECTED_LOAD_ONLY)]) {
        const panel = report(engine, b);
        expect(panel.links.find((l) => l.linkId === "c-track")?.inventory.va).toBe(supplied ? 100 : 0);
        expect(panel.connectedVa).toBe(supplied ? 100 : 0);
      }
    };
    check(true);
    const demo = withUpgradePolicy(ALL, () => b.ok({ type: "demolish_elements", ids: ["rail"], phaseId: "phase-new" }));
    cached.advance(b.head, demo.elements.map((el) => el.id));
    check(false);
    const undo = withUpgradePolicy(ALL, () => b.ok({ type: "undo", revision: demo.revision }));
    cached.advance(b.head, undo.elements.map((el) => el.id));
    check(true);
  });

  it("deleting the rail leaves both heads unsupplied and removes their loads", () => {
    const b = railWithHeads(true);
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const before = report(engine, b).connectedVa;
    const cs = b.ok({ type: "delete_elements", ids: ["rail"], policy: "disconnect" });
    engine.advance(b.head, cs.elements.map(e => e.id));
    expect(uncircuitedLoads(b.head).map(o => o.id)).toEqual(expect.arrayContaining(["hd-1", "hd-2"]));
    expect(report(engine, b).connectedVa).toBeCloseTo(before - 100, 6);
  });

  it("without the flag a head on the rail is still a load on no circuit, and adds nothing to the rail's circuit", () => {
    const b = railWithHeads(false);
    expect(uncircuitedLoads(b.head).map((o) => o.id)).toEqual(expect.arrayContaining(["hd-1", "hd-2"]));
    const check = electricalCheck(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b.head).find((i) => i.kind === "uncircuited");
    expect(check?.elementIds).toEqual(expect.arrayContaining(["hd-1", "hd-2"]));
    expect(report(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b).links.find((l) => l.linkId === "c-track")?.inventory.va).toBeCloseTo(0, 6);
  });

  it("follows edits: a head mounted later, a head put on its own circuit, and the rail taken off its circuit", () => {
    const b = railWithHeads(true);
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const trackVa = () => report(engine, b).links.find((l) => l.linkId === "c-track")?.inventory.va ?? 0;
    expect(trackVa()).toBeCloseTo(100, 6);

    head(b, "hd-3", 0, true);
    expect(trackVa()).toBeCloseTo(150, 6);

    // A head with a circuit of its own counts there, not twice.
    b.ok({ type: "create_service_link", linkId: "c-h3", sourceId: "l1", positions: [23], members: [{ elementId: "hd-3" }], description: "Feature head" });
    const independent = b.el("hd-3");
    if (independent.kind !== "part") throw new Error("Missing head");
    expect(circuitThroughHost(b.head.elements, independent)).toBeNull();
    expect(trackVa()).toBeCloseTo(100, 6);
    expect(report(engine, b).links.find((l) => l.linkId === "c-h3")?.inventory.va).toBeCloseTo(50, 6);

    // The rail on no circuit: its heads are on none either.
    b.ok({ type: "delete_elements", ids: ["c-track"] } as Command);
    expect(uncircuitedLoads(b.head).map((o) => o.id)).toEqual(expect.arrayContaining(["rail", "hd-1", "hd-2"]));
    expect(uncircuitedLoads(b.head).map((o) => o.id)).not.toContain("hd-3");
  });

  it("checks a hosted head against the feeding circuit after a voltage edit and undo", () => {
    const b = railWithHeads(true);
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const mismatch = () => electricalCheck(engine, b.head).filter((i) => i.kind === "incompatible" && i.elementIds.some((id) => id === "hd-1"));
    expect(mismatch()).toHaveLength(0);
    const change = withUpgradePolicy(ALL, () => b.ok({ type: "set_parameters", id: "hd-1", scope: "instance", values: { voltage: 277 } }));
    engine.advance(b.head, change.elements.map((e) => e.id));
    expect(mismatch()).toMatchObject([{ elementIds: ["hd-1", "c-track"] }]);
    const undone = b.ok({ type: "undo", revision: change.revision });
    engine.advance(b.head, undone.elements.map((e) => e.id));
    expect(mismatch()).toHaveLength(0);
  });

  it("moves one load between rails and a direct branch, then restores service through deletion and undo", () => {
    const b = railWithHeads(true);
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const edit = (cmd: Command) => {
      const cs = withUpgradePolicy(ALL, () => b.ok(cmd));
      engine.advance(b.head, cs.elements.map((e) => e.id));
      return cs.revision;
    };
    const check = (track: number, second: number, direct: number, open = false) => {
      for (const e of [engine, new ElectricalLoadEngine(CONNECTED_LOAD_ONLY)]) {
        const panel = report(e, b);
        expect(["c-track", "c-second", "direct"].map((id) => panel.links.find((l) => l.linkId === id)?.inventory.va ?? 0)).toEqual([track, second, direct]);
      }
      expect(uncircuitedLoads(b.head).some((load) => load.id === "hd-1")).toBe(open);
    };
    check(100, 0, 0);
    edit({ type: "place_part", partId: "other", typeId: "type-light", levelId: "lvl-1", position: { x: 24000, y: 5000 }, mark: "TR-2", values: { voltage: 120, load_va: 0 } });
    edit({ type: "create_service_link", linkId: "c-second", sourceId: "l1", positions: [23], members: [{ elementId: "other" }] });
    edit({ type: "set_part_host", ids: ["hd-1"], host: { kind: "part", elementId: "other", at: { x: 25, y: 0 }, heightMm: -50 } });
    expect(b.el("hd-1")).toMatchObject({ position: { x: 24025, y: 5000 } });
    check(50, 50, 0);
    const direct = edit({ type: "create_service_link", linkId: "direct", sourceId: "l1", positions: [25], members: [{ elementId: "hd-1" }] });
    check(50, 0, 50);
    edit({ type: "undo", revision: direct });
    check(50, 50, 0);
    const deleted = edit({ type: "delete_elements", ids: ["other"], policy: "disconnect" });
    check(50, 0, 0, true);
    edit({ type: "undo", revision: deleted });
    check(50, 50, 0);
  });

  it("an engine told only what changed (advance) still counts a head mounted later at the panel and the service", () => {
    const b = railWithHeads(true);
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const mdp = () => engine.report(b.head, "mdp")?.connectedVa ?? 0;
    const before = mdp();
    const l1 = report(engine, b).connectedVa;
    let cs = head(b, "hd-3", 0, true);
    engine.advance(b.head, cs.elements.map((e) => e.id));
    expect(report(engine, b).connectedVa).toBeCloseTo(l1 + 50, 6);
    expect(mdp()).toBeCloseTo(before + 50, 6);
    // Its load changes: only the head changed, and the rail's circuit follows.
    cs = withUpgradePolicy(ALL, () => b.ok({ type: "set_parameters", id: "hd-3", scope: "instance", values: { load_va: 80 } } as Command));
    engine.advance(b.head, cs.elements.map((e) => e.id));
    expect(report(engine, b).connectedVa).toBeCloseTo(l1 + 80, 6);
    expect(mdp()).toBeCloseTo(before + 80, 6);
  });
});
