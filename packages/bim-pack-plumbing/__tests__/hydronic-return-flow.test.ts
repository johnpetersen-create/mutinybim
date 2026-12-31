// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A heating or chilled water return carries what its supply carries, the other way: each coil's own flow on its
 * branch, and their sum at the plant. The coils here draw 5, 15 and 30 gpm, so both mains carry 50.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type SystemKind } from "@permitzip/bim-kernel";
import { partTypeSnapshots } from "../../bim-kernel/__tests__/fixtures/part-type-snapshots";
import { PIPE_VELOCITY_MEASURE, pipeSystemReportOf, PlumbingNetworkEngine } from "../src";

beforeAll(() => installFirstPartyAddOns());

const PORTS = ["supply", "return"] as const;
type Port = (typeof PORTS)[number];
type Service = "heating_water" | "chilled_water" | "hydronic";
/** Heights of the two mains, so neither crosses the other. */
const HEIGHT: Record<Port, number> = { supply: 1000, return: 1600 };
type Direction = PartTypeDefinition["connectors"][number]["direction"];
const EAST: Direction = [1, 0, 0];
const WEST: Direction = [-1, 0, 0];
const SOUTH: Direction = [0, -1, 0];

interface Unit {
  readonly id: string;
  readonly x: number;
  /** On the mains (0) or north of them, on a takeoff. */
  readonly y: number;
  readonly plant?: boolean;
  readonly gpm?: number;
}

function unitType(service: Service, u: Unit, direction: Direction): PartTypeDefinition {
  return {
    familyName: u.plant ? "Plant" : "Coil",
    typeName: u.id,
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors: PORTS.map((id) => ({
      id,
      label: id,
      domain: "pipe",
      systemKind: `${service}_${id}` as SystemKind,
      position: [Number(direction[0]) * 300, Number(direction[1]) * 300, HEIGHT[id]],
      direction,
      shape: "round",
      diameter: 50.8,
      flowDirection: (u.plant === true) === (id === "supply") ? "out" : "in",
      ...(u.gpm === undefined ? {} : { flow: u.gpm }),
    })),
    geometry: [{ kind: "box", center: [0, 0, 900], size: [600, 600, 1800] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
  };
}

/** The first unit (or an open end, when it is null) and the last end both mains. Every other unit taps them. */
function loop(first: Unit | null, others: readonly Unit[], { service = "heating_water" as Service, nominalMm = 50.8 } = {}): ModelState {
  let model: ModelState = { modelId: "return-flow", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    model = result.model;
  };
  const last = others.at(-1);
  if (!last) throw new Error("A loop needs a coil");
  run({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  for (const u of first ? [first, ...others] : others) {
    const direction = u === first ? EAST : u === last ? WEST : SOUTH;
    run({ type: "place_part", partId: u.id, typeId: `type-${u.id}`, partType: unitType(service, u, direction), levelId: "L1", position: { x: u.x, y: u.y }, offsetMm: 0, mark: u.id });
  }
  for (const port of PORTS) {
    const route = {
      type: "route_run", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm, material: "steel" },
      system: { id: port, kind: `${service}_${port}` as SystemKind, name: port }, elevationMm: HEIGHT[port],
    } as const;
    const to = { kind: "part", partId: last.id, connectorId: port } as const;
    run(first
      ? { ...route, idPrefix: `${port}-main`, points: [], from: { kind: "part", partId: first.id, connectorId: port }, to }
      : { ...route, idPrefix: `${port}-main`, points: [{ x: 0, y: 0 }], to });
    for (const u of others.slice(0, -1)) {
      run({ ...route, idPrefix: `${port}-${u.id}`, points: [{ x: u.x, y: 0 }], from: { kind: "run_branch", segmentId: `${port}-main-s1` }, to: { kind: "part", partId: u.id, connectorId: port } });
    }
  }
  return model;
}

const PLANT: Unit = { id: "P-1", x: 0, y: 0, plant: true };
// "C-" sorts before "P-", so an id can't put the plant first by luck.
const COILS: readonly Unit[] = [{ id: "C-1", x: 4000, y: 3000, gpm: 5 }, { id: "C-2", x: 8000, y: 3000, gpm: 15 }, { id: "C-3", x: 12000, y: 0, gpm: 30 }];

function waterReport(model: ModelState, systemId: string) {
  const report = pipeSystemReportOf(model.elements, systemId);
  if (report?.kind !== "water") throw new Error(`No water report for ${systemId}`);
  return report;
}

/** Each pipe's flow, keyed without its port: as the report solves it, as the pipe stores it, and as its "Carries" value. */
function flows(model: ModelState, port: Port) {
  const engine = new PlumbingNetworkEngine();
  const by = (read: (id: string, gpm: number) => number | undefined) =>
    Object.fromEntries(waterReport(model, port).segments.map((s) => [s.elementId.slice(port.length + 1), read(s.elementId, s.gpm)]));
  return {
    report: by((_, gpm) => gpm),
    stored: by((id) => {
      const pipe = model.elements[asElementId(id)];
      return pipe?.kind === "run_segment" ? pipe.flow : undefined;
    }),
    carries: by((id) => engine.carries(model, id)?.value),
  };
}
const everywhere = (flow: Record<string, number>) => ({ report: flow, stored: flow, carries: flow });
const overSpeed = (model: ModelState, port: Port) => waterReport(model, port).segments.filter((s) => s.overVelocity).map((s) => s.elementId);

describe("flows on a hydronic return", () => {
  it.each<Service>(["heating_water", "chilled_water", "hydronic"])("gives each %s return branch its own coil's flow and the main their sum", (service) => {
    const model = loop(PLANT, COILS, { service });
    for (const port of PORTS) expect(flows(model, port)).toEqual(everywhere({ "main-s1": 50, "C-1-s1": 5, "C-2-s1": 15 }));
    expect(waterReport(model, "return")).toMatchObject({ rootLabel: "P-1", peakGpm: 50 });
  });

  it("counts only known coil loads and never roots either main at a deleted plant type", () => {
    const model = loop(PLANT, COILS);
    const coil = partTypeSnapshots(model, "C-2");
    const plant = partTypeSnapshots(model, PLANT.id);
    for (const port of PORTS) {
      for (const snapshot of [model, coil.restored, plant.restored]) {
        expect(waterReport(snapshot, port)).toMatchObject({ rootLabel: "P-1", peakGpm: 50 });
      }
      for (const snapshot of [coil.deleted, coil.missing]) {
        expect(waterReport(snapshot, port)).toMatchObject({ rootLabel: "P-1", peakGpm: 35 });
      }
      for (const snapshot of [plant.deleted, plant.missing]) {
        expect(waterReport(snapshot, port).warnings.map(w => w.message)).toContainEqual(expect.stringMatching(/^No water source is connected/));
      }
    }
  });

  it("checks the return at the supply's speeds, and still flags a return pipe that is too small", () => {
    // 50 gpm is 4.8 ft/s in 2 in. steel and over the 8 ft/s limit in 1 1/4 in.
    const right = loop(PLANT, COILS);
    expect(overSpeed(right, "return")).toEqual([]);
    const speeds = new Map(PIPE_VELOCITY_MEASURE.measure(right).map((m) => [m.elementId as string, m.value]));
    for (const pipe of ["main-s1", "C-1-s1", "C-2-s1"]) {
      expect(speeds.get(`return-${pipe}`)).toBeGreaterThan(0);
      expect(speeds.get(`return-${pipe}`)).toBe(speeds.get(`supply-${pipe}`));
    }
    expect(overSpeed(loop(PLANT, COILS, { nominalMm: 31.75 }), "return")).toEqual(["return-main-s1"]);
  });

  it("counts toward the plant where it joins the middle of the main", () => {
    const model = loop({ id: "C-1", x: 0, y: 0, gpm: 5 }, [{ ...PLANT, x: 4000, y: 3000 }, { id: "C-2", x: 12000, y: 0, gpm: 45 }]);
    expect(waterReport(model, "return")).toMatchObject({ rootLabel: "P-1", peakGpm: 50 });
    // The main is one pipe with 5 gpm on one side of the plant and 45 on the other.
    expect(flows(model, "return").report).toEqual({ "P-1-s1": 50, "main-s1": 45 });
    expect(flows(model, "return").report).toEqual(flows(model, "supply").report);
  });

  it("says no source is connected before the plant is placed, and never counts from a coil", () => {
    const model = loop(null, COILS);
    expect(flows(model, "return")).toEqual(everywhere({ "main-s1": 50, "C-1-s1": 5, "C-2-s1": 15 }));
    expect(waterReport(model, "return").warnings.map((w) => w.message)).toContainEqual(expect.stringMatching(/^No water source is connected to return/));
  });

  it.each([[20, 30], [undefined, undefined]])("counts the coils once where two plants share the mains (%s and %s gpm)", (one, two) => {
    const plant = (id: string, x: number, y: number, gpm?: number): Unit => ({ id, x, y, plant: true, ...(gpm === undefined ? {} : { gpm }) });
    const model = loop(plant("P-1", 0, 0, one), [plant("P-2", 4000, 3000, two), { id: "C-1", x: 8000, y: 3000, gpm: 10 }, { id: "C-2", x: 12000, y: 0, gpm: 40 }]);
    const { report, stored, carries } = flows(model, "return");
    for (const flow of [report, stored, carries]) expect(flow).toMatchObject({ "main-s1": 50, "C-1-s1": 10 });
    // Which plant takes how much isn't known: the count runs to one of them, as it does on the supply.
    expect(report).toEqual(flows(model, "supply").report);
    expect(overSpeed(model, "return")).toEqual([]);
  });
});
