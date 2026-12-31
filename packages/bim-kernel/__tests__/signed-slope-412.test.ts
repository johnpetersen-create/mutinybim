/**
 * @jest-environment node
 *
 * A drain falling the wrong way at the right size of slope (#412). `set_slope` read the intended flow off the pipe's own
 * fall, so a branch running away from its main at 1/8 in. per ft "already" sloped 1/8. What the pipe is joined to now
 * says which way it drains; its own fall counts only when nothing else does.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, drainDirection, executeCommand, validateModel, type BimElement, type Command, type PartTypeDefinition, type RunSegment } from "../src";
import { CW, FT, IN, K15Model, PVC, SAN } from "./k15-fixtures";

installFirstPartyAddOns();

const EIGHTH = 0.125;
const at = (xFt: number, yFt: number, zFt?: number) => ({ x: xFt * FT, y: yFt * FT, ...(zFt === undefined ? {} : { elevationMm: zFt * FT }) });
const seg = (m: K15Model, id: string): RunSegment => {
  const el = m.head.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`${id} is not a run segment`);
  return el;
};
/** Fall toward an end, in inches per foot: negative when the pipe rises toward it. */
const falls = (s: RunSegment, toward: "start" | "end") => {
  const [from, to] = toward === "end" ? [s.start, s.end] : [s.end, s.start];
  return ((from.z - to.z) / Math.hypot(to.x - from.x, to.y - from.y)) * 12;
};
const put = (m: K15Model, el: BimElement) => { m.head = { ...m.head, elements: { ...m.head.elements, [el.id]: el } }; };
/** Tip a pipe the other way about the end that joins its main, as an import or an older edit can leave it. */
function tipped(m: K15Model, id: string, joined: "start" | "end"): void {
  const s = seg(m, id);
  const free = joined === "start" ? "end" : "start";
  put(m, { ...s, [free]: { ...s[free], z: 2 * s[joined].z - s[free].z } } as BimElement);
}
/** A level main and a 16 ft branch into its side, drawn from the main out or from the far end in. */
function branch(drawn: "out" | "in", system: typeof SAN | typeof CW = SAN): { m: K15Model; joined: "start" | "end" } {
  const m = new K15Model();
  m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: PVC(4), system, elevationMm: 2 * FT, ...(system === SAN ? { slopeInPerFt: EIGHTH } : {}), points: [at(0, -20), at(0, 20)] });
  const side = { kind: "run_branch" as const, segmentId: "main-s1" };
  m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: PVC(4), system, elevationMm: 2 * FT, ...(system === SAN ? { slopeInPerFt: EIGHTH } : {}),
    ...(drawn === "out" ? { from: side, points: [at(0, 0), at(16, system === SAN ? -16 : 0)] } : { to: side, points: [at(16, system === SAN ? -16 : 0), at(0, 0)] }) } as Command);
  const s = seg(m, "br-s1");
  return { m, joined: Math.hypot(s.start.x, s.start.y) < Math.hypot(s.end.x, s.end.y) ? "start" : "end" };
}
const grade = (more: Partial<Extract<Command, { type: "set_slope" }>> = {}): Command => ({ type: "set_slope", segmentId: "br-s1", inPerFt: EIGHTH, ...more });

describe.each(["out", "in"] as const)("a branch drawn %s", (drawn) => {
  it("is turned round to fall into its main, holding the joint", () => {
    const { m, joined } = branch(drawn);
    const right = seg(m, "br-s1");
    expect(falls(right, joined)).toBeCloseTo(EIGHTH, 3);
    tipped(m, "br-s1", joined);
    const wrong = seg(m, "br-s1");
    expect(falls(wrong, joined)).toBeCloseTo(-EIGHTH, 3);
    expect(drainDirection(m.head.elements, wrong)).toBe(joined);

    m.ok(grade());
    const now = seg(m, "br-s1");
    expect(falls(now, joined)).toBeCloseTo(EIGHTH, 3);
    expect(now[joined]).toEqual(wrong[joined]);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("is left alone when it already falls that way", () => {
    const { m, joined } = branch(drawn);
    const kept = JSON.stringify(m.head);
    expect(m.refused(grade())).toMatch(new RegExp(`already slopes 1/8" per ft towards its ${joined}$`));
    expect(JSON.stringify(m.head)).toBe(kept);
  });

  it("is still refused a direction its own wye can't take", () => {
    const { m, joined } = branch(drawn);
    expect(m.refused(grade({ flow: `toward_${joined === "start" ? "end" : "start"}` }))).toMatch(/slopes away from the Wye/);
  });

  it("still keeps the service's least slope", () => {
    const { m, joined } = branch(drawn);
    tipped(m, "br-s1", joined);
    expect(m.refused(grade({ inPerFt: 0.0625 }))).toMatch(/flatter than the 1\/8" per ft/);
  });
});

describe("a branch with a bend, both legs falling away from the main", () => {
  it("is turned round whole in one edit", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: PVC(4), system: SAN, elevationMm: 2 * FT, slopeInPerFt: EIGHTH, points: [at(0, -20), at(0, 20)] });
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: PVC(4), system: SAN, elevationMm: 2 * FT, slopeInPerFt: 0.25, from: { kind: "run_branch", segmentId: "main-s1" }, points: [at(0, 0), at(8, -8), at(24, -8)] });
    // The whole branch upside down about its joint at the main.
    const z0 = seg(m, "br-s1").start.z;
    const flip = (z: number) => 2 * z0 - z;
    for (const id of ["br-s1", "br-s2"]) { const s = seg(m, id); put(m, { ...s, start: { ...s.start, z: flip(s.start.z) }, end: { ...s.end, z: flip(s.end.z) } } as BimElement); }
    for (const f of m.fits("br").filter((x) => !x.host)) put(m, { ...f, position: { ...f.position, z: flip(f.position.z) }, ports: f.ports.map((p) => ({ ...p, position: { ...p.position, z: flip(p.position.z) } })) } as BimElement);
    expect(drainDirection(m.head.elements, seg(m, "br-s2"))).toBe("start");
    const before = m.head.elements;
    const preview = executeCommand(m.head, grade());
    expect(preview.ok && preview.summary?.join(" ")).toMatch(/so did the next leg, turned round with it/);
    const turned = m.ok(grade());
    expect(falls(seg(m, "br-s1"), "start")).toBeCloseTo(EIGHTH, 3);
    // Turned at the slope it had; only the first leg was asked for another.
    expect(falls(seg(m, "br-s2"), "start")).toBeCloseTo(0.25, 3);
    expect(validateModel(m.head)).toEqual([]);
    expect(seg(m, "br-s1").start).toEqual((before["br-s1"] as RunSegment).start);
    // Undo checks what it restores by the same rules, so it won't put a drain back to falling away from its main.
    expect(m.refused({ type: "undo", revision: turned.revision })).toMatch(/slopes away from the Wye/);
  });
});

describe("a loose drain", () => {
  const loose = () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: PVC(4), system: SAN, elevationMm: 2 * FT, slopeInPerFt: EIGHTH, points: [at(0, 0), at(16, 0)] });
    return m;
  };

  it("keeps the way it falls when only the size changes", () => {
    const m = loose();
    m.ok(grade({ inPerFt: 0.25 }));
    expect(falls(seg(m, "br-s1"), "end")).toBeCloseTo(0.25, 3);
  });

  it("asks for the direction when the size already matches, and takes it", () => {
    const m = loose();
    expect(drainDirection(m.head.elements, seg(m, "br-s1"))).toBeNull();
    expect(m.refused(grade())).toMatch(/already slopes 1\/8" per ft towards its end\. Nothing it joins says which way it should drain; if that is backward, give flow: toward_start$/);
    m.ok(grade({ flow: "toward_start" }));
    expect(falls(seg(m, "br-s1"), "start")).toBeCloseTo(EIGHTH, 3);
  });
});

describe("a drain between equipment", () => {
  const port = (flowDirection?: "in" | "out"): PartTypeDefinition => ({
    familyName: "Tank", typeName: `${flowDirection ?? "either"} way`, category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    connectors: [{ id: "p", label: "Port", domain: "pipe", systemKind: "sanitary", position: [FT, 0, FT], direction: [1, 0, 0], shape: "round", diameter: 4 * IN, ...(flowDirection ? { flowDirection } : {}) }],
    geometry: [{ kind: "box", center: [0, 0, FT], size: [2 * FT, 2 * FT, 2 * FT] }], symbol: [{ kind: "rect", center: [0, 0], size: [2 * FT, 2 * FT] }],
  });
  /** A 16 ft drain off a tank's port at its start, falling toward its end; its end open. */
  const from = (flowDirection?: "in" | "out") => {
    const m = new K15Model();
    m.ok({ type: "place_part", partId: "T", typeId: "t", partType: port(flowDirection), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: FT, mark: "T-1" });
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: PVC(4), system: SAN, elevationMm: 2 * FT, slopeInPerFt: EIGHTH, from: { kind: "part", partId: "T", connectorId: "p" }, points: [at(1, 0), at(17, 0)] });
    return m;
  };

  it.each([["out", "end"], ["in", "start"], [undefined, null]] as const)("off a port that flows %s drains toward its %s", (flow, toward) => {
    const m = from(flow);
    expect(drainDirection(m.head.elements, seg(m, "br-s1"))).toBe(toward);
  });

  it("is turned to run away from an outlet, whose end can't move, in one edit that undoes", () => {
    const m = from("out");
    const joint = seg(m, "br-s1").start;
    m.ok(grade({ flow: "toward_start" }));
    const backward = seg(m, "br-s1");
    expect([backward.start, falls(backward, "start")]).toEqual([joint, expect.closeTo(EIGHTH, 3)]);
    const preview = executeCommand(m.head, grade());
    if (!preview.ok) throw new Error(preview.error.message);
    expect(Object.keys(preview.readSet)).toEqual(expect.arrayContaining(["br-s1", "T", "t"]));
    const fixed = m.ok(grade());
    expect(seg(m, "br-s1").start).toEqual(joint);
    expect(falls(seg(m, "br-s1"), "end")).toBeCloseTo(EIGHTH, 3);
    m.ok({ type: "undo", revision: fixed.revision });
    expect([seg(m, "br-s1").start, seg(m, "br-s1").end]).toEqual([backward.start, backward.end]);
  });

  it("asks, and changes nothing, when its two ends disagree", () => {
    const m = from("in");
    put(m, { id: asElementId("t2"), version: 1, authoredRev: {}, kind: "part_type", definition: port("in") } as BimElement);
    const s = seg(m, "br-s1");
    m.ok({ type: "place_part", partId: "T2", typeId: "t2", levelId: "lvl-1", position: { x: 40 * FT, y: 0 }, offsetMm: FT, mark: "T-2" });
    put(m, { ...s, links: { ...s.links, end: { elementId: asElementId("T2"), port: "p" } } } as BimElement);
    expect(drainDirection(m.head.elements, seg(m, "br-s1"))).toBe("unclear");
    const kept = JSON.stringify(m.head);
    expect(m.refused(grade({ inPerFt: 0.25 }))).toMatch(/could drain either way: .* Say which way it drains/);
    expect(JSON.stringify(m.head)).toBe(kept);
  });
});

describe("pipe that doesn't drain by gravity", () => {
  it("isn't judged by what it joins: pressure pipe keeps the slope it is given", () => {
    const { m } = branch("out", CW);
    expect(drainDirection(m.head.elements, seg(m, "br-s1"))).toBeNull();
    m.ok(grade({ flow: "toward_end" }));
    expect(falls(seg(m, "br-s1"), "end")).toBeCloseTo(EIGHTH, 3);
    expect(m.refused(grade())).toMatch(/already slopes 1\/8" per ft towards its end$/);
  });

  it("nor is a pumped drain", () => {
    const { m, joined } = branch("out");
    tipped(m, "br-s1", joined);
    put(m, { ...seg(m, "br-s1"), values: { "flow.pumped": true } } as BimElement);
    expect(drainDirection(m.head.elements, seg(m, "br-s1"))).toBeNull();
    expect(m.refused(grade())).toMatch(/already slopes/);
  });
});
