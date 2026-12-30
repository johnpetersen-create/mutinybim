/**
 * @jest-environment node
 *
 * Linked model tone in the 3D canvas: the view's display becomes one
 * Fragments material override, it survives selecting a linked element, and
 * our own elements win picks over a receded linked model.
 */
import * as THREE from "three";
import { referencePresetDisplay, resolveReferenceDisplay, type ReferenceDisplay } from "@permitzip/bim-kernel";
import { NORMAL_REFERENCE_TONE, PICK_HIGHLIGHT_ID, referenceMayWinPick, referenceTone, sameReferenceTone, setReferencePlanFaces, toneMaterial, type ReferenceTone } from "../src/reference-tone";
import { ModelViewer3D } from "../src/viewer";
import { ViewerPalette } from "../src/viewer-colors";

const tone3d = (preset: Parameters<typeof referencePresetDisplay>[0], discipline: "architecture" | "mep" = "architecture") => referenceTone(resolveReferenceDisplay(referencePresetDisplay(preset), "3d", discipline));

describe("plan cuts through linked solids", () => {
  it("keeps the clipped wall visible from above and restores its front faces in 3D", () => {
    const material = new THREE.MeshLambertMaterial();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(6, 3, 0.2), material);
    // Start just under the cut, so the ray can only reach the inside of the wall.
    const ray = new THREE.Raycaster(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(wall)).toHaveLength(0);
    setReferencePlanFaces(material, true);
    const version = material.version;
    setReferencePlanFaces(material, true);
    expect(material.version).toBe(version);
    expect(ray.intersectObject(wall)[0]?.distance).toBeCloseTo(1.5);
    toneMaterial(material, { halftone: true, opacity: 0.4, depthWrite: false });
    setReferencePlanFaces(material, false);
    expect(material.side).toBe(THREE.FrontSide);
    expect(material.opacity).toBeCloseTo(0.4);
    expect(ray.intersectObject(wall)).toHaveLength(0);
  });

  it("blends an uncut tile once without dropping a single-sided underlay or changing depth order", () => {
    const material = new THREE.MeshLambertMaterial();
    const before = jest.fn();
    material.onBeforeRender = before;
    const cut = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1.2);
    const renderer = { clippingPlanes: [cut] } as THREE.WebGLRenderer;
    const tile = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    const draw = (mesh: THREE.Mesh) => {
      mesh.updateMatrixWorld();
      material.onBeforeRender(renderer, new THREE.Scene(), new THREE.OrthographicCamera(), mesh.geometry, mesh, new THREE.Group());
    };
    tile.geometry.computeBoundingBox();
    setReferencePlanFaces(material, true);
    toneMaterial(material, { halftone: false, opacity: 0.4, depthWrite: false });
    draw(tile);
    expect(material.side).toBe(THREE.FrontSide);
    const version = material.version;
    draw(tile);
    expect(material.version).toBe(version);

    // A second tile with the same geometry and material, lifted through the cut.
    const raised = tile.clone();
    raised.position.y = 1;
    draw(raised);
    expect(material.side).toBe(THREE.DoubleSide);
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), material);
    pane.geometry.computeBoundingBox();
    draw(pane);
    const ray = new THREE.Raycaster(new THREE.Vector3(0.1, 1, 0), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(pane)).toHaveLength(1);
    expect(material).toMatchObject({ side: THREE.FrontSide, opacity: 0.4, transparent: true, depthWrite: false });

    cut.constant = 0.25;
    draw(tile);
    expect(material.side).toBe(THREE.DoubleSide);
    expect(before).toHaveBeenCalledTimes(5);
    setReferencePlanFaces(material, false);
    expect(material.onBeforeRender).toBe(before);
    expect(material.side).toBe(THREE.FrontSide);
  });

  it("leaves two-sided sources and LOD lines alone", () => {
    const original = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const lod = Object.assign(new THREE.ShaderMaterial(), { isLodMaterial: true });
    for (const m of [original, lod]) {
      const before = { side: m.side, version: m.version };
      setReferencePlanFaces(m, true);
      expect({ side: m.side, version: m.version }).toEqual(before);
      setReferencePlanFaces(m, false);
      expect({ side: m.side, version: m.version }).toEqual(before);
    }
  });
});

describe("reference tone from the view's display", () => {
  it("halftone architecture is grey and 30% see-through, still writing depth", () => {
    expect(tone3d("halftone").base).toEqual({ halftone: true, opacity: expect.closeTo(0.7), depthWrite: true });
    expect(tone3d("halftone").receded).toBe(true);
  });

  it("normal leaves the file's materials alone and does not recede", () => {
    expect(tone3d("normal")).toEqual(NORMAL_REFERENCE_TONE);
  });

  it("an underlay never writes depth, so it cannot hide our ducts", () => {
    const base = tone3d("underlay").base;
    expect(base?.depthWrite).toBe(false);
    expect(base?.opacity).toBeLessThanOrEqual(0.35);
  });

  it("a see-through MEP model that is not halftone keeps its colours", () => {
    const t = referenceTone(resolveReferenceDisplay({ visible: true, halftone: false, transparencyPct: 50 }, "3d", "mep"));
    expect(t.base).toEqual({ halftone: false, opacity: expect.closeTo(0.5), depthWrite: true });
    expect(t.receded).toBe(true);
  });

  it("category exceptions: hidden doors, walls back in their own opaque colours over a toned model", () => {
    const t = referenceTone(resolveReferenceDisplay({ visible: true, halftone: true, categories: { IFCDOOR: { visible: false }, IFCWALL: { halftone: false } } }, "3d", "architecture"));
    expect(t.overrides).toEqual([
      { category: "IFCDOOR", visible: false, overlay: "halftone" },
      { category: "IFCDOORSTANDARDCASE", visible: false, overlay: "halftone" },
      { category: "IFCWALL", visible: true, overlay: "original" },
      { category: "IFCWALLSTANDARDCASE", visible: true, overlay: "original" },
      { category: "IFCWALLELEMENTEDCASE", visible: true, overlay: "original" },
    ]);
  });

  it("toning a material greys and fades it; clearing puts the file's look back exactly", () => {
    const m = new THREE.MeshLambertMaterial({ color: 0x8b2500 });
    toneMaterial(m, { halftone: true, opacity: 0.4, depthWrite: false });
    expect(m.opacity).toBeCloseTo(0.4);
    expect(m.transparent).toBe(true);
    expect(m.depthWrite).toBe(false);
    expect(m.color.getHex()).not.toBe(0x8b2500);
    toneMaterial(m, { halftone: true, opacity: 0.4, depthWrite: false });
    expect(m.opacity).toBeCloseTo(0.4);
    toneMaterial(m, null);
    expect({ hex: m.color.getHex(), opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite }).toEqual({ hex: 0x8b2500, opacity: 1, transparent: false, depthWrite: true });
  });

  it("the selection highlight is never faded", () => {
    const pick = new THREE.MeshLambertMaterial({ color: 0xff0000 });
    pick.userData.customId = PICK_HIGHLIGHT_ID;
    toneMaterial(pick, { halftone: true, opacity: 0.3, depthWrite: true });
    expect(pick.opacity).toBe(1);
  });

  it("our element wins a pick over a receded linked model, never over a normal one", () => {
    expect(referenceMayWinPick(tone3d("halftone"), true)).toBe(false);
    expect(referenceMayWinPick(tone3d("halftone"), false)).toBe(true);
    expect(referenceMayWinPick(NORMAL_REFERENCE_TONE, true)).toBe(true);
    expect(sameReferenceTone(tone3d("halftone"), tone3d("halftone"))).toBe(true);
    expect(sameReferenceTone(tone3d("halftone"), tone3d("transparent"))).toBe(false);
  });
});

type Call = readonly [string, ...unknown[]];

/** A Fragments model that records what the viewer asks of it. */
function fakeModel(categoryIds: Record<string, number[]> = {}) {
  const calls: Call[] = [];
  const object = new THREE.Group();
  const base = new THREE.MeshLambertMaterial({ color: 0x8b2500 });
  object.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [base, base]));
  const model = {
    object,
    resetHighlight: async (ids?: number[]) => void calls.push(["resetHighlight", ids]),
    highlight: async (ids: number[] | undefined, m: { opacity: number; color: THREE.Color; customId?: string }) => void calls.push(["highlight", ids, { opacity: m.opacity, color: m.color.getHex(), customId: m.customId }]),
    setOpacity: async (ids: number[] | undefined, o: number) => void calls.push(["setOpacity", ids, o]),
    getItemsGeometry: async () => [[{ transform: new THREE.Matrix4(), positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint16Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]) }]],
    getVisible: async () => [true],
    setVisible: async (ids: number[] | undefined, v: boolean) => void calls.push(["setVisible", ids, v]),
    resetVisible: async () => void calls.push(["resetVisible"]),
    getItemsOfCategories: async (res: RegExp[]) => {
      const out: Record<string, number[]> = {};
      for (const [cat, ids] of Object.entries(categoryIds)) if (res.some((r) => r.test(cat))) out[cat] = ids;
      return out;
    },
    raycast: async () => ({ localId: 7, distance: 1, point: new THREE.Vector3() }),
  };
  return { model, calls, base };
}

interface ViewerInternals {
  onReferencesChanged: ModelViewer3D["onReferencesChanged"];
  setReferencePlacement: ModelViewer3D["setReferencePlacement"];
  setReferenceVisible: ModelViewer3D["setReferenceVisible"];
  referencePickRoot: THREE.Group;
  readonly references: ReadonlyMap<string, { readonly hiddenIds: number[] }>;
  addReference: ModelViewer3D["addReference"];
  setReferenceTone: ModelViewer3D["setReferenceTone"];
  select: ModelViewer3D["select"];
  pick: ModelViewer3D["pick"];
}

/** The real viewer methods over fake Fragments models (the WebGL renderer is not needed for tone, selection or pick order). */
function viewerWith(entries: Record<string, ReturnType<typeof fakeModel>["model"]>): ViewerInternals {
  const viewer: object = Object.create(ModelViewer3D.prototype);
  const references = new Map(Object.entries(entries).map(([id, model]) => [id, { model, info: { id, label: id, discipline: "architecture", loadMs: 0, levels: [] }, toIfc: new THREE.Matrix4(), hiddenIds: [], toneHiddenIds: [], categoryIds: new Map() }]));
  Object.assign(viewer, {
    references,
    invalidateShadows: jest.fn(),
    referenceTones: new Map(),
    sessionHiddenReferences: new Set(),
    markers: new Map(),
    markerMaterials: null,
    nativeEntries: [],
    selected: null,
    isolatedLevel: null,
    mode: "3d",
    referencesBoxCache: null,
    fragments: { update: async () => undefined },
    palette: new ViewerPalette(),
    referencePickRoot: new THREE.Group(),
    refreshOrbitFallback: async () => undefined,
    camera: () => new THREE.PerspectiveCamera(),
    renderer: { domElement: {} },
    pickNative: () => ({ source: "native", elementId: "duct-1", point: new THREE.Vector3(), distance: 5 }),
    pickMarker: () => null,
  });
  return viewer as ViewerInternals;
}

describe("the viewer applies the tone to the linked model", () => {
  it("applies the current storey and plan filters when a replacement file arrives", async () => {
    const { model, calls } = fakeModel({ IFCROOF: [8], IFCSPACE: [9] });
    const listeners: Array<() => void> = [];
    const event = () => ({ add: (listener: () => void) => { listeners.push(listener); } });
    const storey = (id: number, ids: number[]) => ({ localId: id, children: ids.map((localId) => ({ localId })) });
    Object.assign(model, {
      getCoordinates: async () => [0, 0, 0],
      getSpatialStructure: async () => ({ category: "IFCBUILDINGSTOREY", children: [storey(1, [7, 8, 9]), storey(2, [10])] }),
      getItemsData: async () => [{ Name: { value: "Level 1" } }, { Name: { value: "Level 2" } }],
      tiles: { onItemSet: event(), onItemUpdated: event(), onItemDeleted: event() },
      onViewUpdated: event(),
    });
    const viewer = viewerWith({});
    Object.assign(viewer, {
      referenceRoot: new THREE.Group(),
      fragments: { load: async () => model, update: async () => undefined },
      isolatedLevel: "Level 1",
      mode: "plan",
      styleReferences: jest.fn(),
      invalidateShadows: jest.fn(),
    });
    const heard: unknown[] = [];
    viewer.onReferencesChanged((id, file, converted) => heard.push([id, file === (model as unknown), converted]));
    await viewer.addReference({ id: "arch", label: "New file", discipline: "architecture", bytes: new ArrayBuffer(8) });
    expect(heard).toEqual([["arch", true, []]]);
    // A piece of the link that arrives later, with nobody touching the page, is drawn too.
    for (const arrived of listeners) {
      Object.assign(viewer, { redrawAsked: false });
      arrived();
      expect(viewer).toMatchObject({ redrawAsked: true });
    }
    expect(listeners).toHaveLength(4);
    expect(calls).toEqual([
      ["setVisible", undefined, false],
      ["setVisible", [7, 8, 9], true],
      ["setVisible", [9], false],
      ["setVisible", [8], false],
    ]);
  });

  describe("with objects its view leaves out", () => {
    const hides = (calls: readonly Call[]) => calls.filter(([name]) => name === "resetVisible" || name === "setVisible").map(([name, ids]) => (name === "resetVisible" ? "all back" : ids));
    /** A file whose owners are read when the test says so. */
    const reading = () => {
      const asked: { answer: (ids: readonly number[]) => void; fail: () => void }[] = [];
      const leavesOut = () => new Promise<readonly number[]>((answer, reject) => { asked.push({ answer, fail: () => reject(new Error("the reader stopped")) }); });
      return { asked, leavesOut };
    };
    /** Waits for the thing itself, however long this machine takes. */
    const until = async (so: () => boolean) => { while (!so()) await new Promise((done) => setTimeout(done)); };
    const tone = (leavesOut: ReferenceTone["leavesOut"]): ReferenceTone => ({ ...NORMAL_REFERENCE_TONE, overrides: [{ category: "IFCROOF", visible: false, overlay: null }], ...(leavesOut ? { leavesOut } : {}) });

    it("hides a category at once, and those when the file has been read", async () => {
      const { model, calls } = fakeModel({ IFCROOF: [8] }), viewer = viewerWith({ arch: model }), { asked, leavesOut } = reading();
      const applied = viewer.setReferenceTone("arch", tone(leavesOut));
      await until(() => hides(calls).length > 1);
      expect(hides(calls)).toEqual(["all back", [8]]);
      asked[0]?.answer([3, 4]);
      await applied;
      expect(hides(calls)).toEqual(["all back", [8], "all back", [8, 3, 4]]);
      // Known now, so a change of anything else shows none of them for a moment.
      await viewer.setReferenceTone("arch", { ...tone(leavesOut), overrides: [] });
      expect(hides(calls).slice(4)).toEqual(["all back", [3, 4]]);
      expect(asked).toHaveLength(1);
    });

    it("asks once more after a failure, keeps the rest hidden, says so, and asks again only when asked to", async () => {
      const { model, calls } = fakeModel({ IFCROOF: [8] }), viewer = viewerWith({ arch: model }), { asked, leavesOut } = reading();
      const applied = viewer.setReferenceTone("arch", tone(leavesOut)), said = applied.then(() => "", (err: Error) => err.message);
      await until(() => asked.length === 1 && hides(calls).length > 1);
      asked[0]?.fail();
      await until(() => asked.length === 2);
      asked[1]?.fail();
      expect(await said).toBe("the reader stopped");
      expect([asked.length, hides(calls)]).toEqual([2, ["all back", [8]]]);
      const again = viewer.setReferenceTone("arch", tone(leavesOut));
      await until(() => asked.length === 3);
      asked[2]?.answer([3]);
      await again;
      expect(hides(calls).at(-1)).toEqual([8, 3]);
      await viewer.setReferenceTone("arch", tone(leavesOut));
      expect(asked).toHaveLength(3);
    });

    it("forgets an answer the view no longer wants, a failure too", async () => {
      const { model, calls } = fakeModel({ IFCROOF: [8] }), viewer = viewerWith({ arch: model }), { asked, leavesOut } = reading();
      const first = viewer.setReferenceTone("arch", tone(leavesOut));
      await until(() => asked.length === 1);
      await viewer.setReferenceTone("arch", tone(undefined));
      asked[0]?.fail();
      await until(() => asked.length === 2);
      asked[1]?.fail();
      await expect(first).resolves.toBeUndefined();
      expect(hides(calls).at(-1)).toEqual([8]);
    });

    it("says nothing of a read that fails once the model is closed", async () => {
      const viewer = viewerWith({ arch: fakeModel().model }), { asked, leavesOut } = reading();
      const applied = viewer.setReferenceTone("arch", tone(leavesOut));
      await until(() => asked.length === 1);
      Object.assign(viewer, { disposed: true });
      asked[0]?.fail();
      await until(() => asked.length === 2);
      asked[1]?.fail();
      await expect(applied).resolves.toBeUndefined();
    });

    it("hides only what the last of two overlapping changes asks for, whichever ends first", async () => {
      const { model } = fakeModel({ IFCROOF: [8] }), gates: (() => void)[] = [], hidden = new Set<number>();
      Object.assign(model, {
        resetVisible: async () => hidden.clear(),
        setVisible: async (ids: number[]) => {
          for (const id of ids) hidden.add(id);
          // The file's rooms: each change waits here until the test lets it go on.
          if (ids.includes(9)) await new Promise<void>((go) => { gates.push(go); });
        },
      });
      const viewer = viewerWith({ arch: model });
      viewer.references.get("arch")?.hiddenIds.push(9);
      const before = viewer.setReferenceTone("arch", tone(async () => [3, 4]));
      await until(() => gates.length === 1);
      const after = viewer.setReferenceTone("arch", tone(undefined));
      await until(() => gates.length === 2);
      gates[1]?.();
      await after;
      gates[0]?.();
      await before;
      expect([...hidden].sort()).toEqual([8, 9]);
    });
  });

  it("halftone greys and fades the model's own materials; normal puts them back", async () => {
    const { model, base } = fakeModel();
    const viewer = viewerWith({ arch: model });
    await viewer.setReferenceTone("arch", tone3d("halftone"));
    expect(base.opacity).toBeCloseTo(0.7);
    expect(base.transparent).toBe(true);
    expect(base.color.getHex()).not.toBe(0x8b2500);
    await viewer.setReferenceTone("arch", NORMAL_REFERENCE_TONE);
    expect({ hex: base.color.getHex(), opacity: base.opacity, transparent: base.transparent }).toEqual({ hex: 0x8b2500, opacity: 1, transparent: false });
  });

  it("selecting a linked element outlines it at full strength in its own colors, and the rest stays halftone", async () => {
    const { model, calls, base } = fakeModel();
    const viewer = viewerWith({ arch: model });
    await viewer.setReferenceTone("arch", tone3d("halftone"));
    calls.length = 0;
    await viewer.select({ source: "reference", referenceId: "arch", localId: 7, point: new THREE.Vector3() });
    expect(calls).toEqual([["resetHighlight", undefined], ["setOpacity", [7], 1]]);
    const picked = (viewer as unknown as { referencePickRoot: THREE.Group }).referencePickRoot;
    expect(picked.children).toHaveLength(1);
    await viewer.select(null);
    expect(picked.children).toHaveLength(0);
    expect(base.opacity).toBeCloseTo(0.7);
  });

  it("keeps the selected outline with its link when hidden, moved and shown", async () => {
    const { model } = fakeModel();
    const viewer = viewerWith({ arch: model });
    await viewer.select({ source: "reference", referenceId: "arch", localId: 7, point: new THREE.Vector3() });
    const root = viewer.referencePickRoot;
    expect(root.visible).toBe(true);
    viewer.setReferenceVisible("arch", false);
    expect(root.visible).toBe(false);
    await viewer.setReferencePlacement("arch", [[1, 0, 0, 3], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]);
    viewer.setReferenceVisible("arch", true);
    expect(root.visible).toBe(true);
    expect(root.children[0]!.getWorldPosition(new THREE.Vector3()).x).toBeCloseTo(3);
    model.getVisible = async () => [false];
    await viewer.setReferenceTone("arch", tone3d("halftone"));
    expect(root.visible).toBe(false);
  });

  it("ignores delayed geometry from a different link with the same local id", async () => {
    const a = fakeModel().model;
    const b = fakeModel().model;
    const viewer = viewerWith({ first: a, second: b });
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    const load = a.getItemsGeometry;
    let started!: () => void;
    const loading = new Promise<void>((resolve) => { started = resolve; });
    a.getItemsGeometry = async () => { started(); await delayed; return load(); };
    const first = viewer.select({ source: "reference", referenceId: "first", localId: 7, point: new THREE.Vector3() });
    await loading;
    await viewer.select({ source: "reference", referenceId: "second", localId: 7, point: new THREE.Vector3() });
    const current = viewer.referencePickRoot.children[0]!;
    expect(current).toBeDefined();
    release();
    await first;
    expect(viewer.referencePickRoot.children[0]).toBe(current);
  });

  it("distinguishes a single identifier containing commas from two identifiers", () => {
    expect(sameReferenceTone({ ...NORMAL_REFERENCE_TONE, hiddenGlobalIds: ["a,b"] }, { ...NORMAL_REFERENCE_TONE, hiddenGlobalIds: ["a", "b"] })).toBe(false);
  });

  it("ignores a delayed GlobalId lookup after restoring a link", async () => {
    const { model, calls } = fakeModel();
    let release: (ids: number[]) => void = () => {};
    const delayed = new Promise<number[]>(resolve => { release = resolve; });
    Object.assign(model, { getLocalIdsByGuids: () => delayed });
    const viewer = viewerWith({ arch: model });
    const pending = viewer.setReferenceTone("arch", { ...NORMAL_REFERENCE_TONE, hiddenGlobalIds: ["old"] });
    await viewer.setReferenceTone("arch", NORMAL_REFERENCE_TONE);
    release([7]);
    await pending;
    expect(calls).not.toContainEqual(["setVisible", [7], false]);
  });

  it("a hidden category is switched off and stays off", async () => {
    const { model, calls } = fakeModel({ IFCDOOR: [3, 4] });
    const viewer = viewerWith({ arch: model });
    await viewer.setReferenceTone("arch", referenceTone(resolveReferenceDisplay({ visible: true, halftone: true, categories: { IFCDOOR: { visible: false } } }, "3d", "architecture")));
    expect(calls).toContainEqual(["setVisible", [3, 4], false]);
  });

  it("Walls hidden switches off standard-case walls too, whatever tone they carry, and leaves curtain walls", async () => {
    const settings: ReferenceDisplay["categories"][] = [{ IFCWALL: { visible: false } }, { IFCWALL: { visible: false }, IFCWALLSTANDARDCASE: { halftone: false } }];
    for (const categories of settings) {
      const { model, calls } = fakeModel({ IFCWALL: [3], IFCWALLSTANDARDCASE: [4, 5], IFCCURTAINWALL: [6] });
      await viewerWith({ arch: model }).setReferenceTone("arch", referenceTone(resolveReferenceDisplay({ visible: true, halftone: true, categories }, "3d", "architecture")));
      const off = calls.flatMap((c) => (c[0] === "setVisible" && c[2] === false ? (c[1] as number[]) : []));
      expect([...off].sort()).toEqual([3, 4, 5]);
    }
  });

  it("an element hidden by GlobalId is switched off; the rest of its category stays", async () => {
    const { model, calls } = fakeModel({ IFCBUILDINGELEMENTPROXY: [3, 4] });
    const guids: Record<string, number> = { "1Rtu0old0Proxy00000001": 3, "1Rtu0old0Proxy00000002": 4 };
    Object.assign(model, { getLocalIdsByGuids: async (ids: string[]) => ids.map((g) => guids[g] ?? null) });
    const viewer = viewerWith({ arch: model });
    const tone = referenceTone(resolveReferenceDisplay({ visible: true, halftone: true, hiddenElements: ["1Rtu0old0Proxy00000001", "missing0000000000000000"] }, "3d", "architecture"));
    expect(tone.hiddenGlobalIds).toEqual(["1Rtu0old0Proxy00000001", "missing0000000000000000"]);
    expect(sameReferenceTone(tone, tone3d("halftone"))).toBe(false);
    await viewer.setReferenceTone("arch", tone);
    expect(calls).toContainEqual(["setVisible", [3], false]);
    expect(calls.some((c) => c[0] === "setVisible" && c[2] === false && (c[1] as number[] | undefined)?.includes(4))).toBe(false);
  });

  it("what a view's Show only leaves out is switched off with the rest it hides, and comes back", async () => {
    const { model, calls } = fakeModel({ IFCDOOR: [3] });
    const viewer = viewerWith({ arch: model });
    const display = resolveReferenceDisplay({ visible: true, halftone: true, categories: { IFCDOOR: { visible: false } } }, "3d", "architecture");
    const leavesOut = async () => [5, 6], tone = referenceTone(display, leavesOut);
    expect([sameReferenceTone(tone, referenceTone(display, leavesOut)), sameReferenceTone(tone, referenceTone(display, async () => [5, 6])), sameReferenceTone(tone, referenceTone(display))]).toEqual([true, false, false]);
    await viewer.setReferenceTone("arch", tone);
    expect(calls).toContainEqual(["setVisible", [3, 5, 6], false]);
    calls.length = 0;
    await viewer.setReferenceTone("arch", referenceTone(display));
    expect(calls).toContainEqual(["setVisible", [3], false]);
  });

  it("hidden hides the model object", async () => {
    const { model } = fakeModel();
    const viewer = viewerWith({ arch: model });
    await viewer.setReferenceTone("arch", tone3d("hidden"));
    expect(model.object.visible).toBe(false);
    await viewer.setReferenceTone("arch", tone3d("halftone"));
    expect(model.object.visible).toBe(true);
  });

  it("our duct behind a halftone wall is the pick; in normal display the nearer wall wins", async () => {
    const { model } = fakeModel();
    const viewer = viewerWith({ arch: model });
    await viewer.setReferenceTone("arch", tone3d("halftone"));
    expect(await viewer.pick(10, 10)).toMatchObject({ source: "native", elementId: "duct-1" });
    await viewer.setReferenceTone("arch", NORMAL_REFERENCE_TONE);
    expect(await viewer.pick(10, 10)).toMatchObject({ source: "reference", referenceId: "arch", localId: 7 });
  });
});
