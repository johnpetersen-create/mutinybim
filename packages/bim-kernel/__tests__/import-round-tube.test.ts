import { roundTubeOf, TUBE_WALL_MM } from "../src/import/round-tube";
import { MESH_GEOMETRY, type ImportGeometry, type ImportIndexedMesh, type ImportPoint } from "../src/import/types";
import { add3, dist3, dot3, scale3, sub3, unit3 } from "../src/routing/geometry";

/** A bend in space: 18° or so at each joint, never in one plane. */
const LINE: readonly ImportPoint[] = [
  { x: 0, y: 0, z: 3000 }, { x: 150, y: 0, z: 3000 }, { x: 290, y: 45, z: 2980 }, { x: 400, y: 140, z: 2930 }, { x: 470, y: 260, z: 2850 },
];
const cross = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

interface Shape {
  readonly sides?: number;
  /** The distance from the line at a ring and an angle round it. */
  readonly radius?: (ring: number, angle: number) => number;
  readonly openEnd?: boolean;
  readonly hub?: boolean;
  /** Each wall face goes to the point this many further round the next ring. */
  readonly twist?: number;
}

/** The mitred tube a tool draws round `line`: each ring lies in the plane that halves the turn there. */
function tube(line: readonly ImportPoint[], { sides = 24, radius = () => 100, openEnd = false, hub = false, twist = 0 }: Shape = {}): ImportIndexedMesh {
  const leg = (i: number) => unit3(sub3(line[i + 1]!, line[i]!));
  const points: ImportPoint[] = [];
  const indices: number[] = [];
  let x = unit3(cross(leg(0), { x: 0, y: 0, z: 1 }));
  line.forEach((at, i) => {
    const along = leg(Math.min(i, line.length - 2));
    const before = i === 0 ? along : leg(i - 1);
    const plane = unit3(add3(before, along));
    const y = cross(before, x);
    for (let j = 0; j < sides; j++) {
      const angle = (2 * Math.PI * j) / sides;
      const out = scale3(add3(scale3(x, Math.cos(angle)), scale3(y, Math.sin(angle))), radius(i, angle));
      points.push(add3(at, sub3(out, scale3(before, dot3(out, plane) / dot3(before, plane)))));
    }
    // Carried on from leg to leg, so the wall doesn't twist.
    x = unit3(sub3(sub3(points[i * sides]!, at), scale3(along, dot3(sub3(points[i * sides]!, at), along))));
  });
  for (let i = 1; i < line.length; i++) {
    for (let j = 0; j < sides; j++) {
      const [a, b] = [(i - 1) * sides + j, (i - 1) * sides + ((j + 1) % sides)];
      const [c, d] = [i * sides + ((j + twist) % sides), i * sides + ((j + 1 + twist) % sides)];
      indices.push(a, b, c, b, d, c);
    }
  }
  const cap = (from: number, at: ImportPoint) => {
    if (hub) {
      const middle = points.push(at) - 1;
      for (let j = 0; j < sides; j++) indices.push(middle, from + j, from + ((j + 1) % sides));
    } else for (let j = 1; j < sides - 1; j++) indices.push(from, from + j, from + j + 1);
  };
  cap(0, line[0]!);
  if (!openEnd) cap((line.length - 1) * sides, line.at(-1)!);
  return { positionsMm: points.flatMap((p) => [p.x, p.y, p.z]), indices, closed: !openEnd };
}

const together = (...meshes: readonly ImportIndexedMesh[]): ImportIndexedMesh => {
  const positionsMm: number[] = [];
  const indices: number[] = [];
  for (const m of meshes) {
    const from = positionsMm.length / 3;
    positionsMm.push(...Array.from(m.positionsMm));
    indices.push(...Array.from(m.indices, (i) => i + from));
  }
  return { positionsMm, indices };
};

const shape = (...meshes: readonly ImportIndexedMesh[]): ImportGeometry => ({ extrusions: [], meshes, bounds: null, unread: MESH_GEOMETRY });

describe("the centre line of a round tube drawn as a mesh", () => {
  it.each([["fan-shaped ends", {}], ["ends with a point in the middle", { hub: true }], ["12 sides", { sides: 12 }], ["48 sides", { sides: 48 }]] as const)("is the middle of every ring: %s", (_name, how) => {
    const read = roundTubeOf(shape(tube(LINE, how)));
    if (typeof read === "string") throw new Error(read);
    expect(read.diameter).toBeCloseTo(200, 6);
    expect(read.points).toHaveLength(LINE.length);
    const [start] = read.points;
    const drawn = start && dist3(start, LINE[0]!) < 1 ? LINE : [...LINE].reverse();
    read.points.forEach((p, i) => expect(dist3(p, drawn[i]!)).toBeLessThan(1e-6));
  });

  it("reads the same whether its faces share their points or not, and whichever way they face", () => {
    const mesh = tube(LINE);
    const positions = Array.from(mesh.indices).flatMap((i) => [mesh.positionsMm[3 * i]!, mesh.positionsMm[3 * i + 1]!, mesh.positionsMm[3 * i + 2]!]);
    const loose = { positionsMm: positions, indices: positions.flatMap((_, i) => (i % 3 === 0 ? [i / 3] : [])).reverse() };
    const [a, b] = [roundTubeOf(shape(mesh)), roundTubeOf(shape(loose))];
    if (typeof a === "string" || typeof b === "string") throw new Error("not read");
    expect(b.diameter).toBeCloseTo(a.diameter, 6);
    expect(b.points).toHaveLength(a.points.length);
  });

  const rounded = (mesh: ImportIndexedMesh, step: number) => ({ ...mesh, positionsMm: Array.from(mesh.positionsMm, (v) => Math.round(v / step) * step) });
  it.each([12, 24, 48, 64, 300])("reads one of %d sides whose points the file rounds", (sides) => {
    for (const hub of [false, true]) {
      const read = roundTubeOf(shape(rounded(tube(LINE, { sides, hub }), sides > 64 ? 1e-4 : 0.01)));
      if (typeof read === "string") throw new Error(read);
      expect(read.diameter).toBeCloseTo(200, 1);
    }
  });

  it("allows a wall point just inside the tolerance and refuses one just outside", () => {
    const bump = (mm: number) => tube(LINE, { radius: (ring, angle) => (ring === 2 && angle === 0 ? 100 + mm : 100) });
    expect(typeof roundTubeOf(shape(bump(TUBE_WALL_MM * 0.8)))).toBe("object");
    expect(roundTubeOf(shape(bump(TUBE_WALL_MM * 1.4)))).toBe("its flexible shape is not a smooth round tube of one size");
  });

  const twice = LINE.map((p) => ({ ...p, y: p.y + 1000 }));
  const loop = Array.from({ length: 13 }, (_, i) => ({ x: 500 * Math.cos((i * Math.PI) / 6), y: 500 * Math.sin((i * Math.PI) / 6), z: 0 }));
  const box = { positionsMm: [0, 0, 0, 500, 0, 0, 500, 200, 0, 0, 200, 0, 0, 0, 200, 500, 0, 200, 500, 200, 200, 0, 200, 200], indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] };
  const around = (() => {
    // Both ends taken off and the rims joined: a tube that runs back into itself.
    const m = tube(loop.slice(0, 12), { openEnd: true });
    const wall = Array.from(m.indices).slice(0, 11 * 24 * 6);
    for (let j = 0; j < 24; j++) wall.push(11 * 24 + j, 11 * 24 + ((j + 1) % 24), j, 11 * 24 + ((j + 1) % 24), (j + 1) % 24, j);
    return { positionsMm: m.positionsMm, indices: wall };
  })();
  it.each([
    ["corrugated", tube(LINE, { radius: (ring) => (ring % 2 ? 103 : 100) }), "its flexible shape is not a smooth round tube of one size"],
    ["squashed", tube(LINE, { radius: (ring, a) => (ring === 2 ? 100 - 8 * Math.sin(a) ** 2 : 100) }), "its flexible shape is not a smooth round tube of one size"],
    ["twisted until its wall cuts through it", tube(LINE, { twist: 6 }), "its flexible shape is not a smooth round tube of one size"],
    ["with an end cut at an angle", (() => {
      const m = tube(LINE);
      return { ...m, positionsMm: Array.from(m.positionsMm, (v, i) => (i < 24 * 3 && i % 3 === 0 ? (m.positionsMm[i + 1] ?? 0) * 0.02 : v)) };
    })(), "the ends of its flexible shape are not square to it"],
    ["getting narrower", tube(LINE, { radius: (ring) => 100 - 5 * ring }), "its flexible shape is not a smooth round tube of one size"],
    ["oval throughout", tube(LINE, { radius: (_ring, a) => 100 - 20 * Math.sin(a) ** 2 }), "its flexible shape has no flat round end"],
    ["eight-sided", tube(LINE, { sides: 8 }), "its flexible shape has no flat round end"],
    ["open at one end", tube(LINE, { openEnd: true }), "its flexible shape is not one closed tube"],
    ["two tubes in one mesh", together(tube(LINE), tube(twice)), "its flexible shape is not one chain of even rings from end to end"],
    ["a tube with something loose beside it", together(tube(LINE), box), "its flexible shape is not one chain of even rings from end to end"],
    ["running back into itself", around, "its flexible shape has no flat round end"],
    ["two rings", tube(LINE.slice(0, 2)), "its flexible shape is one straight piece"],
    ["a box", box, "its flexible shape has no flat round end"],
    ["folded back over itself", tube([LINE[0]!, LINE[1]!, { x: 160, y: 40, z: 3000 }, { x: 120, y: 80, z: 3000 }]), "its flexible shape is not a smooth round tube of one size"],
    ["no faces", { positionsMm: [], indices: [] }, "its flexible shape is not one closed tube"],
    ["a point that isn't a number", { ...tube(LINE), positionsMm: Array.from(tube(LINE).positionsMm, (v, i) => (i === 40 ? NaN : v)) }, "its flexible shape is not one closed tube"],
  ])("gives a reason and no line for one %s", (_name, mesh, reason) => {
    expect(roundTubeOf(shape(mesh))).toBe(reason);
  });

  it("gives no line for a branch: a second tube that shares part of the first one's wall", () => {
    const m = tube(LINE);
    const side = tube([LINE[2]!, { x: 290, y: -300, z: 2980 }, { x: 290, y: -600, z: 2980 }]);
    // One face of each taken out, and the two holes joined.
    const [a, b] = [Array.from(m.indices), Array.from(side.indices)];
    const n = m.positionsMm.length / 3;
    const [p, q] = [a.splice(24 * 6 + 6, 3), b.splice(24 * 6 + 6, 3).map((i) => i + n)];
    const joined = p.flatMap((v, i) => [v, p[(i + 1) % 3]!, q[i]!, p[(i + 1) % 3]!, q[(i + 1) % 3]!, q[i]!]);
    const mesh = { positionsMm: [...Array.from(m.positionsMm), ...Array.from(side.positionsMm)], indices: [...a, ...b.map((i) => i + n), ...joined] };
    expect(roundTubeOf(shape(mesh))).toBe("its flexible shape is not one chain of even rings from end to end");
  });

  it("takes one mesh that was read whole, and nothing else", () => {
    expect(roundTubeOf(shape())).toBe("its flexible shape is not one mesh");
    expect(roundTubeOf(shape(tube(LINE), tube(twice)))).toBe("its flexible shape is not one mesh");
    expect(roundTubeOf({ ...shape(tube(LINE)), unread: "a boolean cut" })).toBe("its shape is a boolean cut");
  });
});
