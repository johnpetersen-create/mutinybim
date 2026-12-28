/**
 * @jest-environment node
 *
 * Showcase A-1097: printed 3D views draw floors, roofs and ceilings. The
 * pavilion's Level 2 floor, Level 1 ceiling and ramp had no solid in a
 * printed 3D view, so its walls stood on nothing and a partition under the
 * floor printed through it. They are solids now, as the gable roof already
 * was: their edges print, and they hide what is behind them. This holds the
 * sheet and its note to that.
 */
import { buildSheetSceneFor, buildViewScene, cameraFrame, isKind, modelToPaper, sceneToSvg, sheetProof, type ModelState, type Primitive, type Vec2 } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { PRINTED_3D_FLOORS_CHASE, PRINTED_3D_FLOORS_IDS, PRINTED_3D_FLOORS_OPENINGS, PRINTED_3D_FLOORS_ORIGIN, PRINTED_3D_FLOORS_SHEET, PRINTED_3D_FLOORS_STAIR_HOLE, PRINTED_3D_FLOORS_VAULT, PRINTED_3D_FLOORS_VIEWS, printed3dFloorsElementIds } from "../src/seed/showcase-printed-3d-floors";

type Line = Extract<Primitive, { kind: "line" }>;
type P3 = { x: number; y: number; z: number };

const FT = 304.8;
const X0 = PRINTED_3D_FLOORS_ORIGIN.x;
const Y0 = PRINTED_3D_FLOORS_ORIGIN.y;
/** A point of the pavilion, in ft from its south-west corner and up from Level 1. */
const at = (x: number, y: number, z: number): P3 => ({ x: X0 + x * FT, y: Y0 + y * FT, z: z * FT });

/** The view's solid printed lines, and a way to put a model point on its paper (through its camera). */
function printed(m: ModelState, viewId: string): { lines: Line[]; paper: (q: P3) => Vec2 } {
  const view = m.elements[viewId];
  const camera = view && isKind(view, "view") ? view.props?.camera3d : undefined;
  if (!camera) throw new Error(`no camera on ${viewId}`);
  const { scene, frame } = buildViewScene(m, viewId);
  const cam = cameraFrame(camera);
  const lines = scene.primitives.filter((p): p is Line => p.kind === "line" && !p.dash);
  return { lines, paper: (q) => { const d = cam.project(q); return modelToPaper(frame, { x: d.u, y: d.v }); } };
}

/** How much of the paper segment a..b (0..1) printed lines lie along. */
function coverage(lines: readonly Line[], a: Vec2, b: Vec2, tolMm = 0.25): number {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const off = (q: Vec2) => Math.abs((q.x - a.x) * uy - (q.y - a.y) * ux);
  const along = (q: Vec2) => (q.x - a.x) * ux + (q.y - a.y) * uy;
  const spans = lines
    .filter((l) => off(l.a) <= tolMm && off(l.b) <= tolMm)
    .map((l): [number, number] => [Math.max(0, Math.min(along(l.a), along(l.b))), Math.min(len, Math.max(along(l.a), along(l.b)))])
    .filter(([t0, t1]) => t1 > t0)
    .sort((p, q) => p[0] - q[0]);
  let total = 0;
  let end = 0;
  for (const [t0, t1] of spans) {
    if (t1 <= end) continue;
    total += t1 - Math.max(t0, end);
    end = t1;
  }
  return total / len;
}

describe("Showcase A-1097: printed 3D views draw floors, roofs and ceilings", () => {
  const m = createShowcaseDemoModel("showcase-a1097");
  const hole = PRINTED_3D_FLOORS_STAIR_HOLE;
  const floorTop = 12;
  const floorBottom = 12 - 8 / 12;

  it("from the south-west, the floor's edge prints outside the walls and hides the top of the Level 1 wall corner behind it", () => {
    const { lines, paper } = printed(m, PRINTED_3D_FLOORS_VIEWS.whole);
    const shown = (a: P3, b: P3) => coverage(lines, paper(a), paper(b));
    // The floor's south edge, top and bottom, 1 ft outside the south wall.
    expect(shown(at(-1, -1, floorTop), at(33, -1, floorTop))).toBeGreaterThan(0.95);
    expect(shown(at(-1, -1, floorBottom), at(33, -1, floorBottom))).toBeGreaterThan(0.95);
    // The roof's south eave, 2 ft out.
    expect(shown(at(-2, -2, 22), at(34, -2, 22))).toBeGreaterThan(0.95);
    // Level 1's south-west wall corner (its 8 in. walls stand on their lines, 4 in. each side) rises 12 ft into the
    // floor: it prints up to the floor's 1 ft overhang, which hides it from 10 ft 8 in. up. (Up to 11 ft 4 in. the
    // floor's own corner edge lies over it on paper; above that nothing should.)
    const corner = (z: number) => at(-4 / 12, -4 / 12, z);
    expect(shown(corner(0.5), corner(10))).toBeGreaterThan(0.95);
    expect(shown(corner(11.4), corner(11.95))).toBe(0);
  });

  it("prints each wall face as one: the openings' outlines show, with no line over or under them or down from the gable's ridge", () => {
    const { lines, paper } = printed(m, PRINTED_3D_FLOORS_VIEWS.whole);
    const shown = (a: P3, b: P3) => coverage(lines, paper(a), paper(b), 0.05);
    const face = -4 / 12;
    for (const o of Object.values(PRINTED_3D_FLOORS_OPENINGS)) {
      for (const x of [o.at - o.width / 2, o.at + o.width / 2]) {
        // The floor's overhang covers the wall from 10 ft 8 in. up.
        expect(shown(at(x, face, o.sill + 0.1), at(x, face, o.sill + o.height - 0.1))).toBeGreaterThan(0.95);
        expect(shown(at(x, face, o.sill + o.height + 0.2), at(x, face, 10.4))).toBeLessThan(0.05);
        expect(shown(at(x, face, 0.2), at(x, face, o.sill - 0.2))).toBeLessThan(0.05);
      }
    }
    // The west gable: its wall runs up past the eaves (22 ft) to the roof, on one face either side of the ridge.
    const gable = m.elements["a1097-wall-l2-3"];
    expect(gable && "bodyProfile" in gable ? gable.bodyProfile : undefined).toHaveLength(3);
    expect(shown(at(face, 12, 12.3), at(face, 12, 22))).toBeLessThan(0.05);
  });

  it("from above, Level 2 cut 4 ft over its floor: the floor and its stair hole print, the partition under the hole shows and the one under the floor and the ceiling do not", () => {
    const { lines, paper } = printed(m, PRINTED_3D_FLOORS_VIEWS.cut);
    const shown = (a: P3, b: P3) => coverage(lines, paper(a), paper(b));
    for (const [a, b] of [[at(-1, -1, floorTop), at(33, -1, floorTop)], [at(33, -1, floorTop), at(33, 25, floorTop)], [at(33, 25, floorTop), at(-1, 25, floorTop)], [at(-1, 25, floorTop), at(-1, -1, floorTop)]] as const) {
      expect(shown(a, b)).toBeGreaterThan(0.95);
    }
    const corners = [at(hole.x0, hole.y0, floorTop), at(hole.x1, hole.y0, floorTop), at(hole.x1, hole.y1, floorTop), at(hole.x0, hole.y1, floorTop)];
    for (let i = 0; i < 4; i++) expect(shown(corners[i]!, corners[(i + 1) % 4]!)).toBeGreaterThan(0.95);
    // The partitions are 5 in. thick and 10 ft tall: their top faces' long edges.
    const half = 2.5 / 12;
    const yHole = (hole.y0 + hole.y1) / 2;
    expect(shown(at(hole.x0 + 1, yHole - half, 10), at(hole.x1 - 1, yHole - half, 10))).toBeGreaterThan(0.95);
    expect(shown(at(hole.x0 + 1, yHole + half, 10), at(hole.x1 - 1, yHole + half, 10))).toBeGreaterThan(0.95);
    expect(shown(at(17 - half, 3, 10), at(17 - half, 11, 10))).toBe(0);
    expect(shown(at(17 + half, 3, 10), at(17 + half, 11, 10))).toBe(0);
    // The ceiling under the floor: not a stroke of it, not even where the floor's triangles meet.
    for (const [a, b] of [[at(1, 1, 9), at(15, 1, 9)], [at(15, 1, 9), at(15, 23, 9)], [at(15, 23, 9), at(1, 23, 9)]] as const) expect(shown(a, b)).toBe(0);
  });

  it("prints the floor as one body round its stair hole and the pipe chase in line with it, with no joint across its cut face", () => {
    const { lines, paper } = printed(m, PRINTED_3D_FLOORS_VIEWS.cut);
    const shown = (a: P3, b: P3) => coverage(lines, paper(a), paper(b));
    const chase = PRINTED_3D_FLOORS_CHASE;
    const corners = [at(chase.x0, chase.y0, floorTop), at(chase.x1, chase.y0, floorTop), at(chase.x1, chase.y1, floorTop), at(chase.x0, chase.y1, floorTop)];
    for (let i = 0; i < 4; i++) expect(shown(corners[i]!, corners[(i + 1) % 4]!)).toBeGreaterThan(0.95);
    // Cut across the ridge at x = 16 ft. Drawn in pieces, the floor had a joint in line with each side of an opening.
    const across = printed(m, PRINTED_3D_FLOORS_VIEWS.vault);
    for (const y of [chase.y0, chase.y1, hole.y0, hole.y1]) {
      expect(coverage(across.lines, across.paper(at(16, y, floorBottom)), across.paper(at(16, y, floorTop)))).toBeLessThan(0.1);
    }
  });

  /** Height above Level 1 of the vault's underside at `y` ft north of the south wall, ft. */
  const vaultAt = (y: number) => 12 + PRINTED_3D_FLOORS_VAULT.ridgeFt - Math.abs(y - 12) * PRINTED_3D_FLOORS_VAULT.pitch;

  it("cut across the ridge, prints the Level 2 vault as two slopes meeting under the roof", () => {
    const { lines, paper } = printed(m, PRINTED_3D_FLOORS_VIEWS.vault);
    const shown = (a: P3, b: P3) => coverage(lines, paper(a), paper(b));
    for (const y of [1 / 3, 24 - 1 / 3]) expect(shown(at(16, y, vaultAt(y)), at(16, 12, vaultAt(12)))).toBeGreaterThan(0.95);
  });

  it("puts its views on A-1097 inside its drawing area, with the note", () => {
    expect(m.elements[PRINTED_3D_FLOORS_SHEET]).toMatchObject({ kind: "sheet", number: "A-1097" });
    const viewports = Object.values(m.elements).filter((e) => e.kind === "viewport" && !e.deleted && (e as { sheetId?: string }).sheetId === PRINTED_3D_FLOORS_SHEET);
    expect(viewports.map((v) => (v as { viewId?: string }).viewId).sort()).toEqual(Object.values(PRINTED_3D_FLOORS_VIEWS).sort());
    const proof = sheetProof(m, PRINTED_3D_FLOORS_SHEET, { projectName: "MutinyBIM Showcase" });
    expect(proof.findings.filter((f) => ["title_block_overflow", "viewport_overhang", "viewport_overlap"].includes(f.kind))).toEqual([]);
    const text = sceneToSvg(buildSheetSceneFor(m, PRINTED_3D_FLOORS_SHEET, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ");
    expect(text).toContain("PRINTED 3D VIEWS DRAW FLOORS, ROOFS AND CEILINGS");
    expect(m.elements[PRINTED_3D_FLOORS_IDS.roof]?.kind).toBe("architecture.roof");
  });

  it("groups exactly the pavilion and keeps clear of the rest of the Showcase", () => {
    const ids = new Set(printed3dFloorsElementIds());
    const floor = m.elements[PRINTED_3D_FLOORS_IDS.floor];
    const group = floor && "groupId" in floor && floor.groupId;
    expect(group).toBeTruthy();
    const gone = (el: object) => "deleted" in el && el.deleted === true;
    const members = Object.values(m.elements).filter((el) => !gone(el) && "groupId" in el && el.groupId === group);
    expect(members.map((el) => el.id).sort()).toEqual([...ids].sort());
    const near = (p: { x: number; y: number }) => p.x > X0 - 20 * FT && p.x < X0 + 50 * FT && p.y > Y0 - 20 * FT && p.y < Y0 + 40 * FT;
    const others = Object.values(m.elements).filter((el) => {
      if (ids.has(el.id) || gone(el)) return false;
      const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number } };
      return [r.position, r.start, ...(r.outline ?? [])].some((p) => p && typeof p.x === "number" && near(p));
    });
    expect(others.map((el) => el.id)).toEqual([]);
  });
});
