/**
 * @jest-environment node
 *
 * Round 15 lane A15 (A0): doors and windows have bodies. The review screenshot
 * (Nov 4): a door placed in a wall left an empty hole in 3D. The wall was
 * cut (fb1104) but nothing filled it: `native-geometry.ts` had no case for
 * an opening and no source gave one a body.
 *
 * Now the Architecture add-on contributes `kernel.class_solids` rows: a door
 * is a frame (two jambs and a head) and a closed leaf flush with the face it
 * opens to (two leaves for a double door); a window is a sill, a frame and
 * see-through glass. Both sit exactly in the void the kernel cuts, as deep
 * as the wall or the type's frame depth. The 3D viewer draws class bodies
 * for any kind; sections and elevations cut the same body (`elementSolid`).
 *
 * Fails on round 14's code: `elementSolids` returns [] for the opening and
 * `elementSolid` returns null (no class solids point existed).
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { registeredMaterialById, phaseStandingOf, planGapsOf, type ModelState, type Wall } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { elementSolid } from "../../bim-kernel/src/drawing/solids";
import { MM } from "../src/coords";
import { changedElements, elementSolids, type Solid } from "../src/native-geometry";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";

installFirstPartyAddOns();

interface P3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function solidsOf(m: Log, id: string): Solid[] {
  const el = m.head.elements[id];
  if (!el) throw new Error(`no ${id}`);
  return elementSolids(el, undefined, m.head as ModelState);
}

/** Mesh corners in kernel plan mm and elevation mm. */
function corners(s: Solid): P3[] {
  const out: P3[] = [];
  const p = s.mesh?.positions ?? new Float32Array();
  for (let i = 0; i < p.length; i += 3) out.push({ x: Math.round(((p[i] ?? 0) + s.center[0]) / MM), y: Math.round(-((p[i + 2] ?? 0) + s.center[2]) / MM), z: Math.round(((p[i + 1] ?? 0) + s.center[1]) / MM) });
  return out;
}

function bounds(points: readonly P3[]): { min: P3; max: P3 } {
  const min = { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)), z: Math.min(...points.map((p) => p.z)) };
  const max = { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)), z: Math.max(...points.map((p) => p.z)) };
  return { min, max };
}

function wallWith(openingType: "door" | "window", extra: Record<string, unknown> = {}): Log {
  const m = twoLevels("a15");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  const size = openingType === "door" ? { widthMm: 900, heightMm: 2100 } : { widthMm: 1200, heightMm: 1200 };
  m.ok({ type: "create_hosted", elementId: "o", kind: "opening", openingType, mark: "101", hostId: "w", s: 3000, side: 1, size, ...extra });
  return m;
}

describe("a15-door-window-bodies", () => {
  it("a door draws a frame and a closed leaf that fill the hole the wall leaves", () => {
    const solids = solidsOf(wallWith("door"), "o");
    expect(solids.map((s) => s.group).sort()).toEqual(["closure", "filler"]);
    const pts = solids.flatMap(corners);
    // Exactly the void: 900 wide about 3000, floor to 2100, as deep as the 200 wall.
    expect(bounds(pts)).toEqual({ min: { x: 2550, y: -100, z: 0 }, max: { x: 3450, y: 100, z: 2100 } });
    // Jamb inner faces, the head's underside and the leaf's 45 mm on the face it opens to (+y).
    expect(pts.some((p) => p.x === 2600 && p.z === 2050)).toBe(true);
    expect(pts.some((p) => p.y === 55 && p.x === 2600 && p.z === 0)).toBe(true);
    // Four boxes (two jambs, head, leaf): six faces of four corners each.
    expect(pts.length).toBe(4 * 24);
  });

  it.each([
    ["SINGLE_SWING_LEFT", 1], ["DOUBLE_DOOR_SINGLE_SWING", 2], ["SLIDING_TO_LEFT", 8], ["FOLDING_TO_LEFT", 2], ["ROLLINGUP", 7], ["SWING_FIXED_LEFT", 1],
  ])("tells what moves in a %s door from the frame round it", (operation, boxes) => {
    const solids = solidsOf(wallWith("door", { values: { "architecture.door_operation": operation } }), "o");
    const panels = corners(solids.find((s) => s.group === "closure") as Solid);
    expect(panels.length).toBe(boxes * 24);
    const frame = bounds(corners(solids.find((s) => s.group === "filler") as Solid)), leaf = bounds(panels);
    expect(frame).toMatchObject({ min: { x: 2550, z: 0 }, max: { x: 3450, z: 2100 } });
    expect(leaf.min.x).toBeGreaterThan(frame.min.x);
    expect(leaf.max.z).toBeLessThan(frame.max.z);
  });

  it("paints a leaf with no finish plain and light, and leaves its frame and any finish of its own alone", () => {
    const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as { material(g: Solid["group"], tint?: number, of?: { materialId?: string }): THREE.MeshStandardMaterial }, {
      visualStyle: "shaded", tieStep: 1, materials: new Map(), palette: new ViewerPalette(), finishOf: ({ materialId }: { materialId?: string }) => registeredMaterialById(materialId ?? "") ?? null,
    });
    const look = ({ color, metalness, map }: THREE.MeshStandardMaterial) => ({ color: `#${color.getHexString()}`, metalness, plain: map === null });
    expect(look(viewer.material("closure"))).toEqual({ color: "#b7b1a6", metalness: 0, plain: true });
    expect(look(viewer.material("filler"))).toMatchObject({ color: "#3c3a37" });
    const wood = { materialId: "architecture.wood_door" };
    expect(look(viewer.material("closure", undefined, wood))).toEqual(look(viewer.material("filler", undefined, wood)));
  });

  it("prints a door in the lines it had before its leaf had a look of its own", () => {
    const m = wallWith("door");
    const body = elementSolid(m.head as ModelState, m.head.elements.o!, 0)!;
    expect(new Set(body.pieces.map((p) => p.finish))).toEqual(new Set([undefined]));
  });

  it.each(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT"])("leaves a transparent pane in the closed %s leaf", (operation) => {
    const m = wallWith("door", { values: { "architecture.door_operation": operation, "architecture.glazed_leaf": true, "material.id": "architecture.wood_door" } });
    const hits = (s: Solid, x: number) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(s.mesh!.positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(s.mesh!.indices, 1));
      const body = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      body.position.set(...s.center);
      body.updateMatrixWorld(true);
      return new THREE.Raycaster(new THREE.Vector3(x, 1, 1), new THREE.Vector3(0, 0, -1)).intersectObject(body).length > 0;
    };
    const solids = solidsOf(m, "o");
    expect(solids.filter((s) => hits(s, 3)).map((s) => s.group)).toEqual(["glazing"]);
    expect(solids.filter((s) => hits(s, 2.58))).toMatchObject([{ group: "filler", materialId: "architecture.wood_door" }]);
    expect(solids.filter((s) => hits(s, 2.65))).toMatchObject([{ group: "closure", materialId: "architecture.wood_door" }]);
    expect(solids.find((s) => s.group === "glazing")!.materialId).toBeUndefined();
  });

  it("resizes a type's pane, respects an opaque override and restores type glazing on reset", () => {
    const m = wallWith("door");
    const key = "architecture.glazed_leaf";
    m.ok({ type: "create_element_type", typeId: "balcony", name: "Balcony door", forKinds: ["opening"],
      size: { widthMm: 1100, heightMm: 2300 }, values: { [key]: true } });
    m.ok({ type: "set_element_type", elementIds: ["o"], typeId: "balcony" });
    const pane = () => solidsOf(m, "o").find((s) => s.group === "glazing");
    expect(pane()).toBeDefined();
    const glass = bounds(corners(pane()!));
    expect(glass.max.x - glass.min.x).toBe(880);
    expect(glass.max.z).toBe(2190);
    m.ok({ type: "set_element_values", elementIds: ["o"], values: { [key]: false } });
    expect(pane()).toBeUndefined();
    m.ok({ type: "set_element_values", elementIds: ["o"], values: { [key]: null } });
    expect(pane()).toBeDefined();
  });

  it("a double door has two leaves; flipped, its leaf is on the other face", () => {
    const double = solidsOf(wallWith("door", { values: { "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING" } }), "o").flatMap(corners);
    expect(double.length).toBe(5 * 24);
    // The 3 mm gap between the leaves at the middle.
    expect(double.some((p) => Math.abs(p.x - 2998.5) <= 1)).toBe(true);
    expect(double.some((p) => Math.abs(p.x - 3001.5) <= 1)).toBe(true);
    expect(double.some((p) => p.x === 3000)).toBe(false);
    const flipped = solidsOf(wallWith("door", { side: -1 }), "o").flatMap(corners);
    expect(flipped.some((p) => p.y === -55 && p.x === 2600)).toBe(true);
    expect(flipped.some((p) => p.y === 55)).toBe(false);
  });

  it("a window draws a sill, a frame and see-through glass at its sill height", () => {
    const solids = solidsOf(wallWith("window"), "o");
    expect(solids.map((s) => s.group).sort()).toEqual(["filler", "glazing"]);
    const frame = bounds(corners(solids.find((s) => s.group === "filler") as Solid));
    const glass = bounds(corners(solids.find((s) => s.group === "glazing") as Solid));
    // The sill stands proud of both faces; the glass is thin and inside the frame.
    expect(frame.min.y).toBe(-125);
    expect(frame.max.y).toBe(125);
    expect(glass.max.y - glass.min.y).toBe(6);
    expect(glass.min.x).toBe(2450);
    expect(glass.max.x).toBe(3550);
    expect(glass.min.z).toBeGreaterThan(frame.min.z);
    expect(glass.max.z).toBe(frame.max.z - 50);
  });

  it("the type's frame depth sets how deep the frame is", () => {
    const m = wallWith("door", { values: { "architecture.frame_depth": 120 } });
    const b = bounds(corners(solidsOf(m, "o")[0] as Solid));
    expect([b.min.y, b.max.y]).toEqual([-60, 60]);
  });

  it("sections and elevations cut the same body", () => {
    const m = wallWith("window");
    const el = m.head.elements.o;
    if (!el) throw new Error("no opening");
    const solid = elementSolid(m.head as ModelState, el, 0);
    expect(solid).toMatchObject({ owner: "o", category: "doors_windows", role: "architecture" });
    // Sill, two jambs, head, bottom rail, glass.
    expect(solid?.pieces.length).toBe(6);
  });

  it("a changed wall rebuilds the door it hosts", () => {
    const before = wallWith("door").head as ModelState;
    const wall = before.elements.w;
    const door = before.elements.o;
    if (wall?.kind !== "wall" || !door) throw new Error("no wall or door");
    const after: ModelState = { ...before, elements: { ...before.elements, w: { ...wall, thickness: 300, version: wall.version + 1 } } };
    const { changed } = changedElements(before, after);
    expect(changed).toEqual(["w", "o"]);
    const [body] = elementSolids(door, undefined, after);
    expect(bounds(corners(body as Solid)).max.y).toBe(150);
  });

  // The 0.2 / 0.5 ms per opening budget is Perf Gate (BIM) row
  // viewer.opening.body.build.250k (scripts/perf/mutinybim/a15-walls-openings.ts).
  // Here: the work each opening's build does.
  it("builds one body per opening, of a fixed number of pieces (viewer.opening.body.build)", () => {
    const m = twoLevels("a15-perf");
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      m.ok({ type: "create_element", elementId: `w${i}`, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: i * 1000 }, end: { x: 12000, y: i * 1000 } } });
      for (let k = 0; k < 5; k++) {
        const id = `o${i}-${k}`;
        m.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: k % 2 === 0 ? "door" : "window", mark: id, hostId: `w${i}`, s: 1200 + k * 2200, side: 1, size: { widthMm: 900, heightMm: 2100 } });
        ids.push(id);
      }
    }
    const model = m.head as ModelState;
    const els = ids.map((id) => model.elements[id]).filter((e) => e !== undefined);
    expect(els).toHaveLength(200);
    // Per type: "<solids> solids, <triangles> triangles". One shape per type means no opening's build grows with the model.
    const workByType = new Map<string, Set<string>>();
    for (const el of els) {
      const bodies = elementSolids(el, undefined, model);
      expect(bodies.length).toBeGreaterThan(0);
      expect(bodies.every((b) => b.elementId === el.id)).toBe(true);
      const triangles = bodies.reduce((n, b) => n + (b.mesh ? b.mesh.indices.length / 3 : 0), 0);
      const type = el.kind === "opening" ? el.openingType : el.kind;
      workByType.set(type, (workByType.get(type) ?? new Set<string>()).add(`${bodies.length} solids, ${triangles} triangles`));
    }
    expect(Object.fromEntries([...workByType].map(([type, shapes]) => [type, [...shapes]]))).toEqual({ door: ["2 solids, 48 triangles"], window: ["2 solids, 72 triangles"] });
  });

  it("window and door 3D/section bodies follow a host wall's startOffsetMm (matching the wall boolean cutout)", () => {
    const m = twoLevels("a15-offset");
    // Clerestory wall raised 1200 mm above L1 (startOffsetMm = 1200)
    m.ok({
      type: "create_element",
      elementId: "w-clerestory",
      kind: "wall",
      levelId: "L1",
      baseOffsetMm: 1200,
      size: { thicknessMm: 200, heightMm: 2400 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    });
    m.ok({
      type: "create_hosted",
      elementId: "win-high",
      kind: "opening",
      openingType: "window",
      mark: "W-HI",
      hostId: "w-clerestory",
      s: 3000,
      side: 1,
      size: { widthMm: 1200, heightMm: 1200 },
    });

    // Wall boolean cutout sits at 1200 + 900 = 2100 .. 1200 + 2100 = 3300 mm.
    const wallPts = corners(solidsOf(m, "w-clerestory")[0] as Solid);
    expect(bounds(wallPts).min.z).toBe(1200);
    expect(bounds(wallPts).max.z).toBe(3600);
    expect(wallPts.some((p) => p.x === 2400 && p.z === 2100)).toBe(true);
    expect(wallPts.some((p) => p.x === 2400 && p.z === 3300)).toBe(true);

    // 3D window frame and glazing MUST align with the exact same Z span [2100, 3300]!
    const winSolids = solidsOf(m, "win-high");
    const frameBounds = bounds(corners(winSolids.find((s) => s.group === "filler") as Solid));
    const glassBounds = bounds(corners(winSolids.find((s) => s.group === "glazing") as Solid));
    expect(frameBounds.min.z).toBe(2100);
    expect(frameBounds.max.z).toBe(3300);
    expect(glassBounds.min.z).toBe(2190);
    expect(glassBounds.max.z).toBe(3250);

    // 2D section/elevation solid uses the same aligned Z span.
    const secSolid = elementSolid(m.head as ModelState, m.head.elements["win-high"]!, 0);
    const secZs = secSolid?.pieces.flatMap((p) => [...p.r0, ...p.r1].map((pt) => pt.z)) ?? [];
    expect(Math.min(...secZs)).toBe(2100);
    expect(Math.max(...secZs)).toBe(3300);

    // Plan cut at 1219 mm is below the 2100 mm sill, so it produces no plan gap.
    expect(planGapsOf(m.head.elements, "w-clerestory")).toEqual([]);

    // Door hosted in a wall raised 600 mm above L1 aligns at [600, 2700].
    m.ok({
      type: "create_element",
      elementId: "w-curb",
      kind: "wall",
      levelId: "L1",
      baseOffsetMm: 600,
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 6000, y: 4000 } },
    });
    m.ok({
      type: "create_hosted",
      elementId: "d-curb",
      kind: "opening",
      openingType: "door",
      mark: "D-HI",
      hostId: "w-curb",
      s: 3000,
      side: 1,
      size: { widthMm: 900, heightMm: 2100 },
    });
    const doorBounds = bounds(corners(solidsOf(m, "d-curb")[0] as Solid));
    expect(doorBounds.min.z).toBe(600);
    expect(doorBounds.max.z).toBe(2700);

    // Curtain wall raised 1200 mm above L1 sits at [1200, 4200].
    m.ok({
      type: "create_element",
      elementId: "w-curtain",
      kind: "wall",
      levelId: "L1",
      baseOffsetMm: 1200,
      size: { thicknessMm: 150, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 8000 }, end: { x: 4800, y: 8000 } },
      values: { "architecture.wall_function": "CURTAIN" },
    });
    const curtainSolids = solidsOf(m, "w-curtain");
    const curtainFrame = bounds(corners(curtainSolids.find((s) => s.group === "filler") as Solid));
    expect(curtainFrame.min.z).toBe(1200);
    expect(curtainFrame.max.z).toBe(4200);
  });

  it("window follows a sloped host wall base (startOffsetMm != endOffsetMm) at its midpoint", () => {
    const m = twoLevels("a15-sloped");
    m.ok({
      type: "create_element",
      elementId: "w-slope",
      kind: "wall",
      levelId: "L1",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    });
    m.ok({
      type: "create_hosted",
      elementId: "win-slope",
      kind: "opening",
      openingType: "window",
      mark: "W-SL",
      hostId: "w-slope",
      s: 3000,
      side: 1,
      size: { widthMm: 1200, heightMm: 1200 },
    });
    const wall = m.head.elements["w-slope"] as Wall;
    const slopedModel: ModelState = {
      ...(m.head as ModelState),
      elements: {
        ...m.head.elements,
        "w-slope": {
          ...wall,
          placement: wall.placement?.kind === "line" ? { ...wall.placement, startOffsetMm: 0, endOffsetMm: 1000 } : wall.placement,
        },
      },
    };
    const winSolids = elementSolids(slopedModel.elements["win-slope"]!, undefined, slopedModel);
    const frameBounds = bounds(corners(winSolids.find((s) => s.group === "filler") as Solid));
    // Midpoint at s = 3000 on 6000 mm wall has base = 500 mm -> sill = 1400, head = 2600.
    expect(frameBounds.min.z).toBe(1400);
    expect(frameBounds.max.z).toBe(2600);
  });

  it("a curtain wall's frame and glass stop at a hosted double door, with jamb mullions and a bar over its head", () => {
    const m = twoLevels("a15-storefront");
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 127, heightMm: 3353 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 7200, y: 0 } }, values: { "architecture.wall_function": "CURTAIN" } });
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "101", hostId: "w", s: 3300, side: 1, size: { widthMm: 1800, heightMm: 2134 }, values: { "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING" } });
    const [a, b, head] = [2400, 4200, 2134];
    /** Each box of a solid: a prism is 8 corners per block, so read the mesh's boxes by connected blocks. */
    const at = (group: string, x: number, z: number): boolean => {
      const s = solidsOf(m, "w").find((q) => q.group === group) as Solid;
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      mesh.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(s.mesh!.positions), 3));
      mesh.geometry.setIndex([...s.mesh!.indices]);
      mesh.position.set(...s.center);
      mesh.updateMatrixWorld();
      return new THREE.Raycaster(new THREE.Vector3(x * MM, z * MM, 5), new THREE.Vector3(0, 0, -1)).intersectObject(mesh).length > 0;
    };
    // Nothing of the wall in the doorway: no sill, mullion, transom or glass.
    for (const x of [a + 10, 3000, 3300, 3600, b - 10]) for (const z of [20, 300, 1200, head - 10]) {
      expect([x, z, at("filler", x, z), at("glazing", x, z)]).toEqual([x, z, false, false]);
    }
    for (const z of [20, 1200, 3000]) {
      expect(at("filler", a - 20, z)).toBe(true);
      expect(at("filler", b + 20, z)).toBe(true);
    }
    for (const x of [a + 10, 3300, b - 10]) {
      expect(at("filler", x, head + 20)).toBe(true);
      expect(at("glazing", x, 2900)).toBe(true);
    }
    // Beside the door the sill and glass carry on.
    expect(at("filler", 700, 20)).toBe(true);
    expect(at("glazing", 700, 1500)).toBe(true);
  });

  it("a curtain wall frames a door only in a phase where it stands", () => {
    const storefront = (door: boolean) => {
      const m = twoLevels("a15-storefront-phase");
      m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 127, heightMm: 3353 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 7200, y: 0 } }, values: { "architecture.wall_function": "CURTAIN" } });
      m.ok({ type: "set_element_phases", ids: ["w"], phaseCreated: "phase-existing" });
      if (!door) return m;
      m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 3300, side: 1, size: { widthMm: 1800, heightMm: 2134 } });
      m.ok({ type: "set_element_phases", ids: ["d"], phaseCreated: "phase-new" });
      return m;
    };
    const frame = (m: Log, phaseId: string) => {
      const solids = elementSolids(m.head.elements["w"] as Wall, undefined, m.head, phaseStandingOf(m.head, { phaseId }));
      return solids.map((q) => [q.group, q.center, q.mesh?.positions.length]);
    };
    expect(frame(storefront(true), "phase-existing")).toEqual(frame(storefront(false), "phase-existing"));
    expect(frame(storefront(true), "phase-new")).not.toEqual(frame(storefront(false), "phase-new"));
  });
});
