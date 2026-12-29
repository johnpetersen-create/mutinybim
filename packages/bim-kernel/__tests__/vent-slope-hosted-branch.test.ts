/**
 * @jest-environment node
 *
 * #1358: `set_slope` on a level piece that hosts a branch fitting partway
 * along it. A vent header with branch vents (a double vent tee mid-header,
 * two branch vents leaving it) has to grade in place (IPC 905.2). The fitting
 * keeps its station on the graded centreline and every branch it carries
 * follows its own opening, both of a double fitting: level branch runs move,
 * plumb runs stretch, a fixed part refuses with the reason.
 */
import { asElementId, collectBranchElements, validateModel, slopeInPerFt, type RunFitting, type RunPoint, type RunSegment } from "../src";
import { FT, K15Model, LAV, PVC, SAN } from "./k15-fixtures";

const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const at = (xFt: number, yFt = 0) => ({ x: xFt * FT, y: yFt * FT });
const near = (a: RunPoint, b: RunPoint) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** A 3 in. stack, a level 3 in. header off it at 9 ft turning down at 14 ft, and 2 in. branch vents off the header at 10 ft. */
function header(sides: readonly (1 | -1)[]): K15Model {
  const m = new K15Model();
  m.ok({ type: "route_run", idPrefix: "vs", levelId: "lvl-1", domain: "pipe", size: PVC(3), system: VENT, elevationMm: 2 * FT, points: [at(0), { ...at(0), elevationMm: 12 * FT }] });
  m.ok({ type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: PVC(3), system: VENT, elevationMm: 9 * FT, from: { kind: "run_branch", segmentId: "vs-s1" }, points: [at(0), at(14), { ...at(14), elevationMm: 5 * FT }] });
  for (const side of sides) {
    const id = side === 1 ? "b1" : "b2";
    m.ok({ type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", size: PVC(2), system: VENT, elevationMm: 9 * FT, from: { kind: "run_branch", segmentId: "vh-s1" }, points: [at(10), at(10, 4 * side), { ...at(10, 4 * side), elevationMm: 5 * FT }] });
  }
  return m;
}

function teeOn(m: K15Model, segmentId: string): RunFitting {
  const tee = Object.values(m.head.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.host?.segmentId === segmentId);
  if (!tee) throw new Error(`no fitting on ${segmentId}`);
  return tee;
}

const foot = (s: RunSegment) => Math.min(s.start.z, s.end.z);
const top = (s: RunSegment) => Math.max(s.start.z, s.end.z);

describe("set_slope grades a header that hosts a branch fitting", () => {
  for (const keep of ["upstream", "downstream"] as const) {
    it(`a double vent tee mid-header follows the graded centreline and both branch vents follow it (keep ${keep})`, () => {
      const m = header([1, -1]);
      const before = teeOn(m, "vh-s1");
      expect(before.family).toBe("dwv.double_vent_tee");
      const drops = { b1: m.seg("b1-s2"), b2: m.seg("b2-s2") };
      m.ok({ type: "set_slope", segmentId: "vh-s1", inPerFt: 0.125, flow: "toward_start", keep });
      const h = m.seg("vh-s1");
      expect(slopeInPerFt(h)).toBeCloseTo(0.125, 3);
      const tee = teeOn(m, "vh-s1");
      // On the graded centreline, at the same share of the piece.
      const t = tee.host!.s / Math.hypot(h.end.x - h.start.x, h.end.y - h.start.y, h.end.z - h.start.z);
      const onAxis = { x: h.start.x + (h.end.x - h.start.x) * t, y: h.start.y + (h.end.y - h.start.y) * t, z: h.start.z + (h.end.z - h.start.z) * t };
      expect(near(tee.position, onAxis)).toBeLessThan(0.01);
      const dz = tee.position.z - before.position.z;
      expect(Math.abs(dz)).toBeGreaterThan(1);
      for (const port of tee.ports) {
        const link = port.link;
        if (!link) throw new Error(`${port.id} is not joined`);
        const branch = m.seg(link.elementId);
        // Each opening still meets its branch, both sides of the double.
        expect(near(branch[link.port as "start" | "end"], port.position)).toBeLessThan(0.01);
        // The level branch piece moved up or down with the tee, still level.
        expect(branch.start.z).toBeCloseTo(branch.end.z, 3);
        expect(branch.start.z).toBeCloseTo(9 * FT + dz, 0);
      }
      // The plumb drops stretched: their feet stayed, their tops moved with the branch.
      for (const id of ["b1", "b2"] as const) {
        const drop = m.seg(`${id}-s2`);
        expect(foot(drop)).toBeCloseTo(foot(drops[id]), 3);
        expect(top(drop)).toBeCloseTo(top(drops[id]) + dz, 0);
      }
    });
  }

  it("a single tee mid-header follows the same way (control)", () => {
    const m = header([1]);
    expect(teeOn(m, "vh-s1").ports).toHaveLength(1);
    m.ok({ type: "set_slope", segmentId: "vh-s1", inPerFt: 0.125, flow: "toward_start", keep: "downstream" });
    const tee = teeOn(m, "vh-s1");
    const branch = m.seg("b1-s1");
    expect(near(branch.start, tee.ports[0]!.position)).toBeLessThan(0.01);
    expect(branch.start.z).toBeCloseTo(branch.end.z, 3);
  });

  it("a branch that ends on a fixed part refuses with the reason", () => {
    const m = new K15Model();
    // A wall lavatory 4 ft off a 3 in. drain; its trap arm leaves the lavatory at its waste and falls 1/4 in. per ft into a sanitary tee on the drain.
    m.place("lav", LAV, 10 * FT, 4 * FT, 0, "LAV-1", 180);
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: PVC(3), system: SAN, elevationMm: 651.3, points: [at(0), at(14)] });
    m.ok({ type: "route_run", idPrefix: "arm", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), system: SAN, points: [at(10, 0)], from: { kind: "part", partId: "lav", connectorId: "waste" }, to: { kind: "run_branch", segmentId: "main-s1" } });
    expect(teeOn(m, "main-s1").ports[0]?.link?.elementId).toBe("arm-s1");
    // Steeper, keeping the outlet end: the tee rises and the trap arm would have to drag the lavatory with it.
    expect(m.refused({ type: "set_slope", segmentId: "main-s1", inPerFt: 0.5, flow: "toward_end", keep: "downstream" })).toMatch(/LAV-1 is connected and stays where it is/);
  });
});

it("keeps the opposite arm of a double vent tee when removing one branch from a graded header", () => {
  const m = header([1, -1]);
  m.ok({ type: "set_slope", segmentId: "vh-s1", inPerFt: 0.125, flow: "toward_start", keep: "upstream" });
  const before = teeOn(m, "vh-s1");
  const other = m.seg("b2-s1");
  const branch = collectBranchElements(m.head.elements, asElementId("b1-s1"), { keepTakeoffs: true });
  expect(branch.takeoffIds).toEqual([before.id]);
  expect(branch.segmentIds).not.toContain(other.id);
  m.ok({ type: "delete_elements", ids: branch.elementIds.filter((id) => !branch.takeoffIds.includes(id)), policy: "disconnect", takeoffs: "keep" });
  const after = teeOn(m, "vh-s1");
  expect(after.id).toBe(before.id);
  expect(after.ports.filter((p) => p.link)).toHaveLength(1);
  expect(after.ports.find((p) => p.link)?.link?.elementId).toBe(other.id);
  expect(m.seg("b2-s1").links).toEqual(other.links);
  expect(validateModel(m.head)).toEqual([]);
});
