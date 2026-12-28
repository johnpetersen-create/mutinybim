/**
 * @jest-environment node
 *
 * Coloring what someone drives: where a point of the steel falls in the
 * picture, when it is painted again, and that the steel always comes back.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, executeCommand, setPartMeshProvider, withUpgradePolicy, type ModelState, type ResolvedBody } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { diggerType } from "../../bim-first-party/src/seed/showcase-digger";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, type Solid } from "../src/native-geometry";
import { WalkPaint, type BodyPaint, type DrivePainter, type PaintedPart } from "../src/walk-paint";
import { WalkPlay } from "../src/walk-play";

/** The digger's stick: 3,600 mm long and 500 mm deep, with a pixel every 400 mm along it and 250 mm up it. */
const STICK: BodyPaint = { bodyId: "stick", from: [0, 5900, 1700], along: [0, 1, 0], up: [0, 0, 1], lengthMm: 3600, depthMm: 500, columns: 10, rows: 3, rgba: new Uint8Array(120).fill(200) };
const painterOf = (update = jest.fn(() => true)) => ({ bodies: [STICK], update, end: jest.fn() }) satisfies DrivePainter;
/** Which pixel each corner of the geometry is on, whole numbers being the pixels' middles. */
const pixels = (geometry: THREE.BufferGeometry) => {
  const uv = geometry.getAttribute("uv");
  return Array.from({ length: uv.count }, (_, i) => [uv.getX(i) * STICK.columns - 0.5, uv.getY(i) * STICK.rows - 0.5] as const);
};
const steelOf = ({ geometry, material }: THREE.Mesh) => ({ geometry, material });

describe("the picture on a body", () => {
  const body = (id: string, turned = 0): ResolvedBody => ({ id, name: id, solids: [], drawnBounds: [], transform: [1, 0, 0, turned, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } as unknown as ResolvedBody);
  function painted() {
    const material = new THREE.MeshStandardMaterial({ color: 0xc08a1e, metalness: 0.6 });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([
      0, 5900, 1450, 0, 9500, 1950, /* halfway, on the top */ 0, 7700, 1950, /* a pin that sticks out past the tip */ 0, 9600, 1700,
    ].map((mm) => mm / 1000), 3)), material);
    const other = new THREE.Mesh(mesh.geometry, material);
    const part = { part: { id: "digger" }, posed: [body("stick")] as readonly ResolvedBody[], meshesOf: (id: string) => (id === "stick" ? [mesh] : []), toDrawn: new THREE.Matrix4().makeScale(1000, 1000, 1000) } satisfies PaintedPart;
    return { mesh, other, part, steel: steelOf(mesh) };
  }

  it("has its first and last pixels on the ends and faces, and holds the end color past them", () => {
    const { mesh, part } = painted();
    const paint = new WalkPaint();
    paint.use(() => painterOf());
    paint.follow(part);
    const at = pixels(mesh.geometry);
    for (const [i, [along, up]] of ([[0, 0], [9, 2], [4.5, 2], [9, 1]] as const).entries()) {
      expect(at[i]?.[0]).toBeCloseTo(along, 5);
      expect(at[i]?.[1]).toBeCloseTo(up, 5);
    }
  });

  it("never writes to the steel that others share, and gives it back", () => {
    const { mesh, other, part, steel } = painted();
    const before = JSON.stringify(steel.material);
    const paint = new WalkPaint(), painter = painterOf();
    paint.use(() => painter);
    paint.follow(part);
    expect(mesh.material).not.toBe(steel.material);
    expect(steelOf(other)).toEqual(steel);
    expect(steel.geometry.getAttribute("uv")).toBeUndefined();
    const gone = jest.fn();
    for (const thing of [mesh.geometry, mesh.material]) thing.addEventListener("dispose", gone);
    paint.drop();
    expect(mesh.geometry).toBe(steel.geometry);
    expect(mesh.material).toBe(steel.material);
    expect(JSON.stringify(steel.material)).toBe(before);
    expect([gone, painter.end].map(({ mock }) => mock.calls.length)).toEqual([2, 1]);
  });

  it("is painted again only once a joint moves or the floor tips", () => {
    const { part } = painted();
    const paint = new WalkPaint(), { update, ...rest } = painterOf();
    paint.use(() => ({ ...rest, update }));
    expect([paint.follow(part), paint.follow(part), paint.follow({ ...part }), update.mock.calls.length]).toEqual([true, false, true, 2]);
    const still = { ...part };
    paint.follow(still);
    update.mockClear();
    still.posed = [body("stick")];
    expect(paint.follow(still)).toBe(false);
    still.posed = [body("stick", 1)];
    expect(paint.follow(still)).toBe(true);
    expect(paint.follow(still, { backMm: 0, frontMm: 40 })).toBe(true);
    expect(update.mock.calls.map((call: unknown[]) => call[1])).toEqual([true, false]);
  });

  it("is steel while the painter has nothing to say, and for a part with no painter", () => {
    const { mesh, part, steel } = painted();
    const paint = new WalkPaint();
    let says = false;
    paint.use(() => painterOf(jest.fn(() => says)));
    paint.follow(part);
    expect(mesh.material).toBe(steel.material);
    says = true;
    part.posed = [body("stick", 1)];
    paint.follow(part);
    expect(mesh.material).not.toBe(steel.material);
    paint.use(() => null);
    expect([paint.follow(part), paint.follow(part)]).toEqual([false, false]);
    expect(steelOf(mesh)).toEqual(steel);
  });
});

describe("in a walk", () => {
  beforeAll(async () => {
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
    Object.defineProperty(globalThis, "Element", { value: class {}, configurable: true });
  });
  const running: (() => void)[] = [];
  afterEach(() => { for (const stop of running.splice(0)) stop(); });
  afterAll(() => {
    setPartMeshProvider(null);
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "Element");
  });

  /** G-453's digger at the origin, someone in its seat, and every mesh the walk made of it. */
  function yard() {
    let model: ModelState = { modelId: "walk-paint", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as const, { type: "place_part", partId: "digger", typeId: "digger-type", partType: diggerType(), levelId: "L1", position: { x: 0, y: 0 }, mark: "DIGGER-1" } as const]) {
      const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    }
    const steel = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
    const meshOf = (solid: Solid): THREE.Mesh => {
      const geometry = solid.mesh ? new THREE.BufferGeometry() : new THREE.BoxGeometry(...solid.size);
      if (solid.mesh) {
        geometry.setAttribute("position", new THREE.BufferAttribute(solid.mesh.positions, 3));
        geometry.setIndex(new THREE.BufferAttribute(solid.mesh.indices, 1));
      }
      const mesh = new THREE.Mesh(geometry, steel);
      mesh.position.set(...solid.center);
      mesh.rotation.y = solid.yaw;
      mesh.userData.elementId = solid.elementId;
      return mesh;
    };
    const still = new THREE.Group();
    for (const part of elementsOfKind(model.elements, "part")) for (const solid of elementSolids(part, DEFAULT_ELEVATIONS, model)) still.add(meshOf(solid));
    const floor = new THREE.Mesh(new THREE.BoxGeometry(80, 0.1, 80), steel);
    floor.position.y = -0.05;
    const rigged: THREE.Mesh[] = [];
    const play = new WalkPlay({
      part: (id) => {
        const part = model.elements[asElementId(id)], type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
        return part?.kind === "part" && type?.kind === "part_type" ? { part, definition: type.definition } : null;
      },
      partIds: () => ["digger"],
      partIdOf: (hit) => { const id: unknown = hit.object.userData.elementId; return typeof id === "string" ? id : null; },
      solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model),
      mesh: ({ solid }) => { const mesh = meshOf(solid); rigged.push(mesh); return mesh; },
      hide: () => still.children.filter((o) => o.visible).map((o) => { o.visible = false; return () => { o.visible = true; }; }),
      settled: () => undefined,
    });
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(-2.6, 1.65, -0.5);
    camera.lookAt(0, 1.65, -0.5);
    const walk = new GameWalkController();
    walk.start(camera, null, () => [still, floor]);
    running.push(() => { play.stop(); walk.stop(); });
    const tick = (seconds: number, code?: string) => {
      const press = (type: string) => code && window.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code: `Key${code}`, key: code }));
      press("keydown");
      for (let t = 0; t < seconds - 1e-9; t += 1 / 60) { walk.step(1 / 60); play.step(1 / 60, walk, camera); }
      press("keyup");
    };
    const update = jest.fn(() => true);
    play.paint.use(() => painterOf(update));
    tick(0.1);
    play.use(walk, camera);
    if (!play.driving()) throw new Error("someone should be driving");
    tick(0.2);
    return { play, walk, camera, tick, update, painted: () => rigged.filter((mesh) => mesh.material !== steel) };
  }

  it("lies along the digger's stick, corner on corner, and follows a joint but not a slew's worth of standing still", () => {
    const { tick, update, painted } = yard();
    const at = painted().flatMap((mesh) => pixels(mesh.geometry));
    expect(painted()).toHaveLength(1);
    const reach = (axis: 0 | 1) => [Math.min(...at.map((p) => p[axis])), Math.max(...at.map((p) => p[axis]))];
    expect([...reach(0), ...reach(1)].map((n) => Math.round(n * 1000) / 1000)).toEqual([0, 9, 0, 2]);
    update.mockClear();
    tick(0.5);
    expect(update).not.toHaveBeenCalled();
    tick(0.5, "T");
    expect(update.mock.calls.length).toBeGreaterThan(20);
  });

  it.each([
    ["getting off", ({ play, walk, camera, tick }: ReturnType<typeof yard>) => { play.use(walk, camera); tick(1 / 60); }, 0],
    ["leaving the walk", ({ play }: ReturnType<typeof yard>) => play.stop(), 0],
    ["the model changing", ({ play, walk }: ReturnType<typeof yard>) => play.redraw(walk), 0],
    ["nothing", () => undefined, 1],
  ] as const)("after %s, the digger is as it should be", (_, happens, left) => {
    const it = yard();
    expect(it.painted()).toHaveLength(1);
    happens(it);
    expect(it.painted()).toHaveLength(left);
  });
});
