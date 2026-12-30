/**
 * @jest-environment node
 *
 * An outlet that faces up (#406): out of it straight up, an elbow, over to its own riser or header. "Nearest" never tees
 * one piece of equipment into the riser of another; naming that riser still does.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { validateModel, type Command, type LibraryEntry, type RunSegment } from "../src";
import { K15Model } from "./k15-fixtures";

installFirstPartyAddOns();

const FT = 304.8;
const SERVICES = {
  "cold water": { kind: "domestic_cold_water" as const, material: "copper" as const, extra: {} },
  "chilled water": { kind: "chilled_water_supply" as const, material: "steel" as const, extra: {} },
  "pumped sanitary": { kind: "sanitary" as const, material: "pvc" as const, extra: { pumped: true } },
};
type Service = keyof typeof SERVICES;
const EVERY = Object.keys(SERVICES) as Service[];
const outlet = (service: Service): LibraryEntry => ({ id: "test:outlet-up@1", definition: {
  familyName: "Synthetic pump", typeName: "2 in. discharge up", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [],
  connectors: [{ id: "out", label: "Discharge", domain: "pipe", systemKind: SERVICES[service].kind, position: [0, 0, 600], direction: [0, 0, 1], shape: "round", diameter: 50.8, flowDirection: "out" }],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [400, 400, 600] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" },
} });

const at = (x: number, y: number, z?: number) => ({ x: x * FT, y: y * FT, ...(z !== undefined ? { elevationMm: z * FT } : {}) });
const run = (service: Service) => ({ type: "route_run" as const, levelId: "lvl-1", domain: "pipe" as const, size: { shape: "pipe" as const, nominalMm: 50.8, material: SERVICES[service].material }, system: { id: "s", kind: SERVICES[service].kind, name: "Service" }, ...SERVICES[service].extra });
const port = (partId: string) => ({ kind: "part" as const, partId, connectorId: "out" });

/** Two alike pieces of equipment 4 ft apart, A with its own riser. */
function pair(service: Service): K15Model {
  const m = new K15Model();
  m.place("A", outlet(service), 0, 0, 0, "P-A");
  m.place("B", outlet(service), 4 * FT, 0, 0, "P-B");
  m.ok({ ...run(service), idPrefix: "a", from: port("A"), elevationMm: 10 * FT, points: [at(0, 0)] });
  return m;
}
const riserB = (m: K15Model, service: Service, x: number, y: number, foot: number) => m.ok({ ...run(service), idPrefix: "b", elevationMm: foot * FT, points: [at(x, y, foot), at(x, y, 12)] });
const header = (m: K15Model, service: Service, y: number, z: number) => m.ok({ ...run(service), idPrefix: "h", elevationMm: z * FT, points: [at(-5, y), at(20, y)] });
const join = (service: Service, into: string, elementId = "B", end = "out"): Command => ({ type: "connect_into", from: [{ elementId, port: end }], into, idPrefix: "j", ...SERVICES[service].extra });
/** Where B stands and how it is turned: joining its port may change neither. */
const pose = (m: K15Model) => {
  const { links: _links, version: _version, authoredRev: _rev, ...rest } = m.part("B");
  return rest;
};
const alone = (m: K15Model) => {
  expect(validateModel(m.head)).toEqual([]);
  expect(m.seg("a-s1").branches).toEqual([]);
};

describe.each(EVERY)("%s: B's outlet and its own riser", (service) => {
  it.each([[8, 0], [8, 3], [4, 0]])("reaches the riser's open foot above it at (%i, %i), whether named or nearest", (x, y) => {
    for (const into of ["b-s1", "nearest"]) {
      const m = pair(service);
      riserB(m, service, x, y, 6);
      const stood = pose(m);
      const saved = m.ok(join(service, into));
      alone(m);
      expect(m.part("B").links?.out?.elementId).toMatch(/^j-/);
      expect(m.seg("b-s1").links.start?.elementId).toMatch(/^j-/);
      // It leaves straight up out of the port, which hasn't moved.
      const first = m.seg("j-1-s1");
      expect([first.start.x, first.start.y, first.start.z].map(Math.round)).toEqual([Math.round(4 * FT), 0, 600]);
      expect(Math.hypot(first.end.x - first.start.x, first.end.y - first.start.y)).toBeLessThan(0.01);
      expect(first.end.z).toBeGreaterThan(first.start.z);
      expect(pose(m)).toEqual(stood);
      m.ok({ type: "undo", revision: saved.revision });
      expect(m.part("B").links?.out).toBeUndefined();
      expect(m.seg("b-s1").links.start).toBeUndefined();
    }
  });

  it("goes to its header, not into A's nearer riser", () => {
    const m = pair(service);
    header(m, service, 5, 9);
    m.ok(join(service, "nearest"));
    alone(m);
    expect(m.takeoffsOn("h-s1")).toHaveLength(1);
  });

  it("is refused, with the riser named, when A's riser is all there is", () => {
    const m = pair(service);
    const kept = JSON.stringify(m.head.elements);
    const refused = m.refused(join(service, "nearest"));
    expect(refused).toContain("P-A's own 2\"");
    expect(refused).toContain("(a-s1)");
    expect(refused).toContain("Route a riser or header for P-B's discharge, or name that run");
    expect(JSON.stringify(m.head.elements)).toBe(kept);
    // On purpose is still allowed.
    m.ok(join(service, "a-s1"));
    expect(m.takeoffsOn("a-s1")).toHaveLength(1);
  });

  it("keeps to that from a stub already drawn off B", () => {
    const m = pair(service);
    m.ok({ ...run(service), idPrefix: "stub", from: port("B"), elevationMm: 3 * FT, points: [at(4, 0)] });
    expect(m.refused(join(service, "nearest", "stub-s1", "end"))).toContain("P-A's own");
    riserB(m, service, 8, 0, 6);
    m.ok({ type: "auto_connect_runs", a: { elementId: "stub-s1", port: "end" }, b: { elementId: "b-s1", port: "start" }, idPrefix: "j" });
    alone(m);
    expect(m.seg("stub-s1").links.end?.elementId).toMatch(/^j-/);
  });

  it("takes a first point straight above the outlet as the height of the run", () => {
    for (const given of [{}, { elevationMm: 600 }]) {
      const m = pair(service);
      m.ok({ ...run(service), ...given, idPrefix: "j", from: port("B"), points: [at(4, 0, 4), at(8, 0)] });
      alone(m);
      expect(m.fits("j").map((f) => f.fittingType)).toEqual(["elbow"]);
      expect((m.el("j-s2") as RunSegment).start.z).toBeCloseTo(4 * FT, 1);
    }
  });

  it("gives the clearance needed where the elbow has no room, and changes nothing", () => {
    const m = pair(service);
    const kept = JSON.stringify(m.head.elements);
    expect(m.refused({ ...run(service), idPrefix: "j", from: port("B"), elevationMm: 620, points: [at(8, 0)] })).toMatch(/faces up: leave about .*90° elbow plus the shortest straight piece/);
    header(m, service, 5, 1);
    expect(m.refused(join(service, "h-s1"))).toContain("so the run has to be above it");
    expect(m.part("B").links?.out).toBeUndefined();
    expect(JSON.stringify(Object.fromEntries(Object.entries(m.head.elements).filter(([id]) => !id.startsWith("h-"))))).toBe(kept);
  });
});

it("steps across to a header that isn't quite overhead", () => {
  const m = pair("cold water");
  header(m, "cold water", 0.5, 9);
  m.ok(join("cold water", "h-s1"));
  alone(m);
  expect(m.fits("j").map((f) => f.fittingType).sort()).toEqual(["elbow", "elbow", "tee"]);
});

it("gravity drains still share: a second fixture's nearest run may be the first one's", () => {
  const m = new K15Model();
  const down = (service: Service): LibraryEntry => {
    const entry = outlet(service);
    const [out] = entry.definition.connectors;
    if (!out) throw new Error("no outlet");
    return { ...entry, definition: { ...entry.definition, connectors: [{ ...out, position: [0, 0, 0], direction: [0, 0, -1] }] } };
  };
  m.place("A", down("pumped sanitary"), 0, 0, 0, "F-A");
  m.place("B", down("pumped sanitary"), 6 * FT, 2 * FT, 0, "F-B");
  const { pumped: _pumped, ...drain } = { pumped: undefined, ...run("pumped sanitary") };
  m.ok({ ...drain, size: { shape: "pipe", nominalMm: 101.6, material: "pvc" }, idPrefix: "a", from: port("A"), elevationMm: -3 * FT, points: [at(0, 0), at(20, 0)] });
  m.ok({ type: "connect_into", from: [{ elementId: "B", port: "out" }], into: "nearest", idPrefix: "j" });
  expect(m.part("B").links?.out).toBeDefined();
});
