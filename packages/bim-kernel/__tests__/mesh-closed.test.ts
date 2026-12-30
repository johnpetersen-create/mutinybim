/**
 * @jest-environment node
 *
 * Which meshes have an inside (`meshIsClosed`): a cut through one is filled, hides what is behind it and holds a
 * leader's end. It goes by where the edges are, so a body whose faces keep their own corners is closed.
 *
 * Fails on the previous code, which went by corner numbers: every beam or column with its own outline, and every
 * class body made of several, was an open sheet.
 */
import { closedTriangleMeshVolumeM3, signedClosedTriangleMeshVolumeM3, beamSectionMesh, columnSectionPlan, uprightSectionMesh, type Beam, type Column } from "../src";
import { meshEdges, meshIsClosed, type WorldMesh } from "../src/drawing/mesh-projection";
import { planProjector, projectSolidFaces } from "../src/drawing/projection";
import { elementSolid } from "../src/drawing/solids";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const I_SHAPE = [[-100, 0], [-100, -10], [-5, -10], [-5, -290], [-100, -290], [-100, -300], [100, -300], [100, -290], [5, -290], [5, -10], [100, -10], [100, 0]].map(([x = 0, y = 0]) => ({ x, y }));
const TUBE = { sectionOutline: [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }], sectionHole: [{ x: -90, y: -90 }, { x: -90, y: 90 }, { x: 90, y: 90 }, { x: 90, y: -90 }] };

const mesh = (positions: ArrayLike<number>, indices: ArrayLike<number>): WorldMesh => {
  const at = Float64Array.from(positions);
  const corners = Uint32Array.from(indices);
  return { positions: at, indices: corners, edges: meshEdges(at, corners) };
};
function members(): Log {
  const m = twoLevels("mesh-closed");
  m.ok({ type: "create_element", elementId: "b", levelId: "L1", kind: "beam", placement: { kind: "line", start: { x: 123.4, y: 5.6 }, end: { x: 4321.1, y: 987.6 } }, baseOffsetMm: 3000, sectionOutline: I_SHAPE });
  m.ok({ type: "create_element", elementId: "tube", levelId: "L1", kind: "column", placement: { kind: "point", position: { x: 1000, y: 2000 }, rotationDeg: 33 }, size: { heightMm: 3500 }, ...TUBE });
  m.ok({ type: "create_element", elementId: "h", levelId: "L1", kind: "column", placement: { kind: "point", position: { x: 5000, y: 2000 }, rotationDeg: 12 }, size: { heightMm: 3500 }, sectionOutline: I_SHAPE });
  // A tapered ring with a round-cornered opening off its middle, and the H with a corner halfway along one face.
  m.ok({ type: "create_element", elementId: "ring", levelId: "L1", kind: "column", placement: { kind: "point", position: { x: 700_000_123.4, y: -300_000_567.8 }, rotationDeg: 71 }, size: { heightMm: 3500 }, sectionOutline: [{ x: -200, y: -150 }, { x: 200, y: -100 }, { x: 180, y: 120 }, { x: 0, y: 160 }, { x: -210, y: 90 }], sectionHole: Array.from({ length: 24 }, (_, i) => ({ x: 20 + 60 * Math.cos((i * Math.PI) / 12), y: -10 + 60 * Math.sin((i * Math.PI) / 12) })) });
  m.ok({ type: "create_element", elementId: "spare", levelId: "L1", kind: "column", placement: { kind: "point", position: { x: 5000, y: 9000 } }, size: { heightMm: 3500 }, sectionOutline: [...I_SHAPE, { x: 0, y: 0 }] });
  return m;
}
/** Six times the volume its triangles enclose. */
const volume6 = ({ positions: p, indices }: WorldMesh) => {
  let v = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a = 0, b = 0, c = 0] = [0, 1, 2].map((k) => 3 * (indices[t + k] ?? 0));
    const q = (i: number) => p[i] ?? 0;
    v += q(a) * (q(b + 1) * q(c + 2) - q(b + 2) * q(c + 1)) - q(a + 1) * (q(b) * q(c + 2) - q(b + 2) * q(c)) + q(a + 2) * (q(b) * q(c + 1) - q(b + 1) * q(c));
  }
  return v;
};

describe("a mesh with an inside", () => {
  it.each([["b", 6800 * Math.hypot(4197.7, 982)], ["tube", 7600 * 3500], ["h", 6800 * 3500], ["spare", 6800 * 3500]])("%s is closed, and encloses its own section", (id, mm3) => {
    const m = members();
    const solid = elementSolid(m.head, element(m.head, id), 0);
    if (!solid?.mesh) throw new Error("no mesh");
    expect(meshIsClosed(solid.mesh)).toBe(true);
    expect(volume6(solid.mesh) / 6 / mm3).toBeCloseTo(1, 6);
  });

  it("is closed round an opening with many corners, a long way from the origin", () => {
    const m = members();
    const solid = elementSolid(m.head, element(m.head, "ring"), 0);
    if (!solid?.mesh) throw new Error("no mesh");
    expect(meshIsClosed(solid.mesh)).toBe(true);
  });

  it("is not one with a cap missing, a triangle turned over, a hole or no thickness", () => {
    const m = members().head;
    const beam = beamSectionMesh(element(m, "b") as Beam, 0);
    const plan = columnSectionPlan(element(m, "h") as Column);
    const upright = plan && uprightSectionMesh(plan, 0, 3500);
    if (!beam || !upright) throw new Error("no section");
    for (const { positionsMm, indices } of [beam, upright]) {
      expect(meshIsClosed(mesh(positionsMm, indices))).toBe(true);
      const sides = 6 * I_SHAPE.length;
      expect(meshIsClosed(mesh(positionsMm, indices.slice(0, sides)))).toBe(false);
      expect(meshIsClosed(mesh(positionsMm, indices.slice(3)))).toBe(false);
      const [a = 0, b = 0, c = 0, ...rest] = indices;
      expect(meshIsClosed(mesh(positionsMm, [a, c, b, ...rest]))).toBe(false);
    }
    expect(meshIsClosed(mesh([0, 0, 0, 1000, 0, 0, 0, 1000, 0], [0, 1, 2]))).toBe(false);
    expect(meshIsClosed(mesh([], []))).toBe(false);
  });

  it("is one with a triangle turned over, where its neighbours share its corners", () => {
    // A pyramid whose top is two corners in one place. Its base looks in, then out: it encloses the same space.
    const at = [0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 100];
    const sides = [0, 1, 3, 0, 3, 2, 1, 2, 4];
    expect(meshIsClosed(mesh(at, [0, 1, 2, ...sides]))).toBe(true);
    expect(meshIsClosed(mesh(at, [0, 2, 1, ...sides]))).toBe(true);
    expect(meshIsClosed(mesh(at, sides))).toBe(false);
  });

  it("gives a plan its section at the cut, as a plain column does", () => {
    const m = members();
    m.ok({ type: "create_element", elementId: "box", levelId: "L1", kind: "column", placement: { kind: "point", position: { x: 9000, y: 0 } }, size: { heightMm: 3500, widthMm: 200, depthMm: 300 } });
    for (const [id, mm2] of [["h", 6800], ["tube", 7600], ["box", 60_000]] as const) {
      const solid = elementSolid(m.head, element(m.head, id), 0);
      if (!solid) throw new Error("no solid");
      const faces = projectSolidFaces(solid, planProjector(false, 1200));
      const area = faces.reduce((sum, f) => sum + Math.abs(f.poly.reduce((s, q, i) => { const r = f.poly[(i + 1) % f.poly.length] ?? q; return s + q.u * r.v - r.u * q.v; }, 0)) / 2, 0);
      expect(area / mm2).toBeCloseTo(1, 5);
      expect(faces.every((f) => f.poly.every((q) => Math.abs(q.near - 1200) < 1e-6))).toBe(true);
    }
  });
});

it("checks opposite mesh edges including subdivided seams only when requested", () => {
  // The origin-to-X edge is split at 500 mm on one face of a 1 m tetrahedron.
  const points = [0, 0, 0, 1000, 0, 0, 0, 1000, 0, 0, 0, 1000, 500, 0, 0];
  const split = [0, 2, 4, 4, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
  const whole = [0, 2, 1, ...split.slice(6)];
  expect(closedTriangleMeshVolumeM3(points, whole)).toBeCloseTo(1 / 6);
  expect(closedTriangleMeshVolumeM3(points, split)).toBeUndefined();
  expect(signedClosedTriangleMeshVolumeM3(points, split, true)).toBeCloseTo(1 / 6);
  expect(signedClosedTriangleMeshVolumeM3(points, [...split].reverse(), true)).toBeCloseTo(-1 / 6);
  expect(signedClosedTriangleMeshVolumeM3(points, split.slice(3), true)).toBeUndefined();
  expect(signedClosedTriangleMeshVolumeM3(points, [...split, 0, 2, 4], true)).toBeUndefined();
  points[13] = 0.01;
  expect(signedClosedTriangleMeshVolumeM3(points, split, true)).toBeUndefined();
});
