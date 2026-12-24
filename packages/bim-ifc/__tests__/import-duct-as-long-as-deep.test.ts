/**
 * @jest-environment node
 *
 * A rectangular duct drawn as a box, whose stated length fits more than one edge of the box (Revit draws a level duct
 * as its footprint pushed up by its depth, so one as long as it is deep fits both). Its openings, or the pieces it
 * joins, say which way it runs. When they don't, it stays linked and says why.
 *
 * Fails before the fix: the level piece came in standing upright, its joins open.
 */
import { asElementId, type RunSegment } from "@permitzip/bim-kernel";
import { importIfc, exportIfc } from "../src";
import type { IfcText } from "./i9-fixtures";
import { hostModel } from "./i9-fixtures";
import { READ, fitting, join, linkedReasons, plan, port, start, type P3 } from "./revit-mep-fixtures";

const SUPPLY = { "System Classification": "Supply Air", "System Name": "Supply 1" };
const UNSETTLED = "its shape is a box, the length the file states fits more than one of its edges, and neither its openings nor what it joins says which of them it runs along";

/** An `x` by `y` footprint centred at `at` in plan, pushed up `up` from `at`'s height, with its stated length. */
function box(t: IfcText, name: string, at: P3, x: number, y: number, up: number, lengthMm: number, entity = "IFCDUCTSEGMENT", xDir: P3 = [1, 0, 0]): number {
  const id = t.product("Level 1", entity, name, [0, 0, 0], t.body([t.extrude(t.rect(x, y), up, t.axis3(at, [0, 0, 1], xDir))]), "$");
  t.pset("Mechanical", [id], SUPPLY);
  const real = Number.isInteger(lengthMm) ? `${lengthMm}.` : String(lengthMm);
  const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Dimensions',$,(#${t.add("IFCPROPERTYSINGLEVALUE", `'Length',$,IFCLENGTHMEASURE(${real}),$`)})`);
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${set}`);
  return id;
}
const r = (q: { x: number; y: number; z: number }) => [q.x, q.y, q.z].map((v) => Math.round(v) + 0);
const lines = (p: ReturnType<typeof plan>) => p.records.filter((e): e is RunSegment => e.kind === "run_segment").map((e) => ({ line: [r(e.start), r(e.end)], size: e.size.shape === "rect" ? [Math.round(e.size.width), Math.round(e.size.height)] : null, joins: Object.keys(e.links).length }));

/** Three level ducts in a row, 300 wide and 400 deep, the middle one `length` long. `placed`: the ports have places. */
function row(length: number, placed: boolean, order: readonly number[] = [0, 1, 2]): IfcText {
  const t = start();
  const spans = [[0, 2000], [2000, 2000 + length], [2000 + length, 4000 + length]] as const;
  const ids = new Map(order.map((i) => {
    const [a, b] = spans[i]!;
    return [i, box(t, `Duct ${i}`, [(a + b) / 2, 0, 3000], b - a, 300, 400, b - a)];
  }));
  const at = (i: number, end: 0 | 1) => port(t, ids.get(i)!, end ? "End" : "Start", placed ? [spans[i]![end], 0, 3200] : null, [end ? 1 : -1, 0, 0]);
  const ports = [0, 1, 2].map((i) => [at(i, 0), at(i, 1)] as const);
  join(t, ports[0]![1], ports[1]![0]);
  join(t, ports[1]![1], ports[2]![0]);
  return t;
}

describe("a level duct about as long as it is deep", () => {
  it.each([399, 399.5, 400, 400.19, 401, 403].flatMap((length) => [[length, true], [length, false]] as const))("%s mm long in a row, 400 deep: lies level and joins both (ports placed: %s)", (length, placed) => {
    const p = plan(row(length, placed));
    expect(linkedReasons(p)).toEqual([]);
    expect(lines(p)[1]).toEqual({ line: [[2000, 0, 3200], [Math.round(2000 + length), 0, 3200]], size: [300, 400], joins: 2 });
  });

  it("reads the same whatever the file order", () => {
    const p = plan(row(400, false, [2, 1, 0]));
    expect(lines(p).map((l) => l.line).sort()).toEqual(lines(plan(row(400, false))).map((l) => l.line).sort());
  });

  it("lies level between two elbows whose openings the file doesn't place, on any heading", () => {
    for (const [ux, uy] of [[1, 0], [0, 1]] as const) {
      const t = start();
      const id = box(t, "Stub", [0, 0, 3000], ux ? 400 : 300, ux ? 300 : 400, 400, 400);
      const elbows = [1, -1].map((s) => {
        const e = fitting(t, "IFCDUCTFITTING", "Elbow", [s * ux * 300, s * uy * 300, 3200], []);
        join(t, port(t, id, "", null), port(t, e.id, "", null));
        return e;
      });
      expect(elbows).toHaveLength(2);
      expect(lines(plan(t))).toEqual([{ line: [[0 - 200 * ux, 0 - 200 * uy, 3200], [200 * ux, 200 * uy, 3200]], size: [300, 400], joins: 0 }]);
    }
  });

  it.each([17, 45, -60])("lies level in a row turned %s° in plan, its openings not placed", (deg) => {
    const t = start();
    const [ux, uy] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const ids = [[-1200, 2000], [0, 400], [1200, 2000]].map(([c, length]) => box(t, "Duct", [ux * c!, uy * c!, 3000], length!, 300, 400, length!, "IFCDUCTSEGMENT", [ux, uy, 0]));
    const at = (i: number) => port(t, ids[i]!, "", null);
    join(t, at(0), at(1));
    join(t, at(1), at(2));
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    const middle = p.records.filter((e): e is RunSegment => e.kind === "run_segment")[1]!;
    expect([Math.hypot(middle.end.x - middle.start.x, middle.end.y - middle.start.y), middle.end.z - middle.start.z].map(Math.round)).toEqual([400, 0]);
    expect(Object.keys(middle.links)).toHaveLength(2);
  });

  it("with one end free, follows the one piece it joins", () => {
    const t = start();
    const a = box(t, "Duct", [-1000, 0, 3000], 2000, 300, 400, 2000);
    const b = box(t, "Stub", [200, 0, 3000], 400, 300, 400, 400);
    join(t, port(t, a, "", null), port(t, b, "", null));
    expect(lines(plan(t)).map((l) => l.line)).toEqual([[[-2000, 0, 3200], [0, 0, 3200]], [[0, 0, 3200], [400, 0, 3200]]]);
  });
});

describe("an upright duct about as long as one of its sides", () => {
  it.each([true, false])("stays upright between upright ducts (ports placed: %s)", (placed) => {
    const t = start();
    const spans = [[1000, 3000], [3000, 3400], [3400, 5400]] as const;
    const ports = spans.map(([lo, hi]) => {
      const id = box(t, "Riser", [0, 0, lo], 300, 400, hi - lo, hi - lo);
      return [port(t, id, "Bottom", placed ? [0, 0, lo] : null, [0, 0, -1]), port(t, id, "Top", placed ? [0, 0, hi] : null, [0, 0, 1])] as const;
    });
    join(t, ports[0]![1], ports[1]![0]);
    join(t, ports[1]![1], ports[2]![0]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(lines(p)[1]).toMatchObject({ line: [[0, 0, 3000], [0, 0, 3400]], joins: 2 });
  });
});

describe("when nothing settles it", () => {
  it("stays linked with nothing joined and no opening placed", () => {
    const t = start();
    box(t, "Alone", [0, 0, 3000], 400, 300, 400, 400);
    // Its push is no match; both sides of its footprint are.
    box(t, "Square", [3000, 0, 3000], 400, 400, 250, 400);
    const p = plan(t);
    expect(lines(p)).toEqual([]);
    expect(linkedReasons(p)).toEqual([UNSETTLED, UNSETTLED]);
  });

  it.each([true, false])("stays linked when one opening is joined at contradictory ends (top first: %s)", (topFirst) => {
    const t = start();
    const stub = box(t, "Stub", [0, 0, 3000], 400, 300, 400, 400);
    const west = box(t, "Level", [-1200, 0, 3000], 2000, 300, 400, 2000);
    const top = box(t, "Riser", [0, 0, 3400], 400, 300, 2000, 2000);
    const opening = port(t, stub, "", null);
    const level = port(t, west, "End", [-200, 0, 3200]);
    const upright = port(t, top, "Bottom", [0, 0, 3400], [0, 0, -1]);
    for (const neighbour of topFirst ? [upright, level] : [level, upright]) join(t, opening, neighbour);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([UNSETTLED]);
    expect(lines(p)).toHaveLength(2);
  });

  it("stays linked when its openings point two ways", () => {
    const t = start();
    const id = box(t, "Bent", [0, 0, 3000], 400, 300, 400, 400);
    port(t, id, "West", [-200, 0, 3200]);
    port(t, id, "Top", [0, 0, 3400]);
    expect(linkedReasons(plan(t))).toEqual([UNSETTLED]);
  });

  it("a branch on its side doesn't outvote its ends, and is no end when they aren't placed", () => {
    for (const ends of [true, false]) {
      const t = start();
      const id = box(t, "Stub", [0, 0, 3000], 400, 300, 400, 400);
      port(t, id, "West", ends ? [-200, 0, 3200] : null);
      port(t, id, "East", ends ? [200, 0, 3200] : null);
      port(t, id, "Tap", [0, 0, 3400]);
      const p = plan(t);
      expect(lines(p).map((l) => l.line)).toEqual(ends ? [[[-200, 0, 3200], [200, 0, 3200]]] : []);
      expect(linkedReasons(p)).toEqual(ends ? [] : [UNSETTLED]);
    }
  });
});

it("this app's own ducts as long as they are wide or deep, level, sloped or upright, joined or alone, import again as they were", () => {
  const model = hostModel();
  const base = { version: 1, authoredRev: {} };
  const L = Object.values(model.elements).find((e) => e.kind === "level")!;
  const system = { ...base, id: asElementId("sys"), kind: "mep_system" as const, name: "Supply 1", systemKind: "supply_air", domain: "duct" as const };
  const run = (id: string, a: P3, b: P3, width: number, height: number): RunSegment => ({ ...base, id: asElementId(id), kind: "run_segment", domain: "duct", systemId: system.id, levelId: L.id, start: { x: a[0], y: a[1], z: a[2] }, end: { x: b[0], y: b[1], z: b[2] }, size: { shape: "rect", width, height }, links: {}, branches: [], flow: 0 }) as RunSegment;
  const all = [
    run("deep", [0, 0, 3000], [400, 0, 3000], 300, 400),
    run("cube", [0, 2000, 3000], [0, 2400, 3000], 400, 400),
    run("back", [400, 4000, 3000], [0, 4000, 3000], 400, 300),
    run("riser", [0, 6000, 1000], [0, 6000, 1400], 400, 300),
    run("turned", [0, 8000, 3000], [240, 8320, 3000], 400, 300),
  ];
  const elements = { ...model.elements, [system.id]: system, ...Object.fromEntries(all.map((e) => [e.id, e])) };
  const { text } = exportIfc({ model: { ...model, elements } as typeof model, project: { id: "test", name: "Ducts" }, timeStamp: "2026-12-23T00:00:00" });
  const p = importIfc(text, { model: hostModel(), ...READ });
  expect(linkedReasons(p)).toEqual([]);
  expect(lines(p).map((l) => l.line).sort()).toEqual(all.map((e) => [r(e.start), r(e.end)]).sort());
});
