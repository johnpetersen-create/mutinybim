/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  DISCIPLINE_POINT,
  buildLinkedReferenceIndex,
  drawPartSymbol,
  linkedSnapCandidates,
  PARTS_WALL_END_HOST_FEATURE,
  PARTS_WALL_FACE_HOST_FEATURE,
  VIEW_SYMBOL_SCALE_FEATURE,
  buildViewScene,
  builtinPartType,
  executeCommand,
  modelToPaperPoint,
  nearestWallFace,
  viewOnPaper,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type SheetReference,
} from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks, contribute, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { CLIENT_FEATURES, SERVER_FEATURES } from "@permitzip/bim-sync";
import { clearLinkedReference, setLinkedReferenceModels } from "../src/editor/linked-reference/linked-reference-store";
import { dragWallFace, nearestPlacementFace, drawingPlacementCommand, drawingPlacementTarget, isWallFaceMountable } from "../src/editor/placement";

installFirstPartyAddOns();

const FT = 304.8;

function runCmds(cmds: readonly Command[]): ModelState {
  let m: ModelState = { modelId: "editor-wall-snap", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => {
    for (const c of cmds) {
      const r = executeCommand(m, c);
      if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
      m = { ...r.model, revision: (m.revision + 1) as Revision };
    }
    return m;
  });
}

describe("editor wall-face placement snapping and protocol feature advertisement", () => {
  it("advertises parts:wall_face_host, parts:wall_end_host, and graphics:symbol_scale on both client and server", () => {
    expect(CLIENT_FEATURES).toContain(PARTS_WALL_FACE_HOST_FEATURE);
    expect(SERVER_FEATURES).toContain(PARTS_WALL_FACE_HOST_FEATURE);
    expect(CLIENT_FEATURES).toContain(PARTS_WALL_END_HOST_FEATURE);
    expect(SERVER_FEATURES).toContain(PARTS_WALL_END_HOST_FEATURE);
    expect(CLIENT_FEATURES).toContain(VIEW_SYMBOL_SCALE_FEATURE);
    expect(SERVER_FEATURES).toContain(VIEW_SYMBOL_SCALE_FEATURE);
  });

  it("places and slides a duplex on the active IFC cut with no native walls", () => {
    const commands: Command[] = [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_view", viewId: "plan", name: "Power", viewType: "floor_plan",
        crop: { min: { x: -500, y: -500 }, max: { x: 6000, y: 4000 } },
        props: { level: "Level 1", scale: 96, discipline: "electrical" } },
    ];
    const model = runCmds(commands);
    const view = model.elements.plan;
    if (view?.kind !== "view") throw new Error("expected plan");
    const vop = viewOnPaper(model, view, buildViewScene(model, "plan").frame);
    const models = [{ modelId: "arch", version: "arch-v2", label: "Architect", elements: [
      { globalId: "below", ifcClass: "IfcWall", name: "Lower", box: [0, 0, -3000, 5000, 170, 0] },
      { globalId: "above", ifcClass: "IfcWall", name: "Upper", box: [0, 0, 3000, 5000, 170, 6000] },
      { globalId: "here", ifcClass: "IfcWall", name: "Partition", box: [0, 0, 0, 5000, 140, 3000] },
    ] }] as const;
    const index = buildLinkedReferenceIndex(models);
    const at = { x: 1500, y: 170 };
    const linked = () => linkedSnapCandidates(index, { at, reachMm: 450, zMm: 1200 });
    const paper = modelToPaperPoint(vop, { ...at, z: 450 });
    const result = drawingPlacementTarget(model, vop, paper, 450, undefined, { wallSnap: true, linked });
    if (!result.ok) throw new Error(result.reason);
    expect(result.target).toMatchObject({ position: { x: 1500, y: 140 }, rotationDeg: 0, host: { globalId: "here" } });
    const segments = [0, 0, 5000, 0, 0, 123.4, 5000, 123.4];
    const background: SheetReference = { tone: "ink", pen: "medium", plan: {
      id: "arch-v2", level: { name: "Level 1", elevationMm: 0 }, cutHeightMm: 1200,
      source: { file: "test.ifc", sha256: "test" }, wallCuts: { here: segments },
      layers: [{ id: "cut", kind: "cut", category: "IFCWALL", discipline: "architecture", segments }],
      bounds: { min: { x: 0, y: 0 }, max: { x: 5000, y: 140 } }, labels: [],
    } };
    expect(nearestPlacementFace(model, "L1", at, linked(), vop, [background])?.position).toEqual({ x: 1500, y: 123.4 });
    const duplex = builtinPartType("builtin:duplex-receptacle@1")!;
    const place = drawingPlacementCommand({ kind: "new", typeId: duplex.id, definition: duplex.definition, inModel: false, heightMm: 450, rotationDeg: 90 }, result.target, "p");
    setLinkedReferenceModels(models);
    const placed = runCmds([...commands, place]);
    const part = placed.elements.p;
    if (part?.kind !== "part") throw new Error("missing duplex");
    const bases: number[] = [];
    drawPartSymbol(placed, part, (a, b) => {
      if (a.x === b.x && b.y > a.y) bases.push(a.y);
    }, () => {}, null, "medium", { scale: 96, circle: () => {} });
    expect(bases).toEqual([140, 140]);
    const drag = dragWallFace(placed, ["p"], { x: 250, y: -200 }, vop)!;
    expect(dragWallFace(placed, ["p"], { x: 250, y: 1 }, vop, [background])?.position).toEqual({ x: 1750, y: 123.4 });
    clearLinkedReference();
    expect(drag.rotationDeg).toBe(180);
    const moved = runCmds([...commands, place, { type: "set_part_host", ids: ["p"], host: drag.host },
      { type: "move_elements", ids: ["p"], delta: { x: 250, y: -30 } }]);
    expect(moved.elements.p).toMatchObject({ position: { x: 2000, y: 0 }, rotationDeg: 180, offsetMm: 450,
      host: { kind: "linked_wall_face", linkedModelId: "arch", globalId: "here", stationMm: 2000, side: -1 } });
    const mixed = runCmds([...commands, { type: "add_architecture", levelId: "L1",
      walls: [{ wallId: "w", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, thicknessMm: 160, heightMm: 3000 }],
      rooms: [], openings: [], casework: [] }]);
    expect(nearestPlacementFace(mixed, "L1", at, linked())?.host.kind).toBe("linked_wall_face");
    expect(nearestPlacementFace(mixed, "L1", { x: 1500, y: 85 }, linked())?.host.kind).toBe("wall_face");
  });

  it("does not snap to a standard-case wall when the view hides Walls", () => {
    const model = (categories?: Record<string, { visible: boolean }>, props = {}, more: readonly Command[] = []) => runCmds([
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_view", viewId: "plan", name: "Power", viewType: "floor_plan", crop: { min: { x: -500, y: -500 }, max: { x: 6000, y: 4000 } },
        props: { level: "Level 1", scale: 96, ...(categories ? { references: { arch: { visible: true, halftone: true, categories } } } : {}), ...props } },
      ...more,
    ]);
    const index = buildLinkedReferenceIndex([{ modelId: "arch", version: "arch-v2", label: "Architect", elements: [
      { globalId: "here", ifcClass: "IfcWallStandardCase", name: "Partition", box: [0, 0, 0, 5000, 140, 3000] },
    ] }]);
    const at = { x: 1500, y: 170 };
    const snapped = (m: ModelState) => {
      const view = m.elements.plan;
      if (view?.kind !== "view") throw new Error("expected plan");
      return nearestPlacementFace(m, "L1", at, linkedSnapCandidates(index, { at, reachMm: 450, zMm: 1200 }), viewOnPaper(m, view, buildViewScene(m, "plan").frame));
    };
    expect(snapped(model())?.host.kind).toBe("linked_wall_face");
    expect(snapped(model({ IFCDOOR: { visible: false } }))?.host.kind).toBe("linked_wall_face");
    expect(snapped(model({ IFCWALL: { visible: false } }))).toBeNull();
    // The same for a wall left out by Show only, which the view's template can set too.
    expect(snapped(model(undefined, { showOnlyDisciplines: ["architecture"] }))?.host.kind).toBe("linked_wall_face");
    expect(snapped(model(undefined, { showOnlyDisciplines: ["plumbing"] }))).toBeNull();
    const templated = model(undefined, {}, [{ type: "create_view_template", viewTemplateId: "t", name: "Pipes", locks: ["discipline"], props: { showOnlyDisciplines: ["plumbing"] } }, { type: "set_view_properties", viewId: "plan", props: { viewTemplateId: "t" } }]);
    expect(snapped(templated)).toBeNull();
    // A discipline only the firm knows, asked for by a pointer outside the model's scope.
    const shell = { id: "firm:shell", label: "Shell", display: { colour: "#112233" }, importedClasses: [{ entity: "IfcWall" }] };
    const plain = model(), plan = plain.elements.plan;
    if (plan?.kind !== "view") throw new Error("expected plan");
    const firms: ModelState = { ...plain, elements: { ...plain.elements, [plan.id]: { ...plan, props: { ...plan.props, showOnlyDisciplines: [shell.id] } } } };
    expect(snapped(firms)).toBeNull();
    bindModelPacks(firms.modelId, PackSet.create([], { firm: [contribute(DISCIPLINE_POINT, [shell])] }));
    try { expect(snapped(firms)?.host.kind).toBe("linked_wall_face"); } finally { unbindModelPacks(firms.modelId); }
  });

  it("identifies wall-mountable parts and snaps plan placement flush to the wall finish face with wall_face host", () => {
    const duplex = builtinPartType("builtin:duplex-receptacle@1")!;
    const sw = builtinPartType("builtin:switch-single-pole@1")!;
    const panel = builtinPartType("builtin:panelboard-225@1")!;
    const troffer = builtinPartType("builtin:troffer-2x4-led@1")!;
    const occ = builtinPartType("builtin:occupancy-sensor-ceiling@1")!;

    expect(isWallFaceMountable(duplex.definition)).toBe(true);
    expect(isWallFaceMountable(sw.definition)).toBe(true);
    expect(isWallFaceMountable(panel.definition)).toBe(true);
    expect(isWallFaceMountable(troffer.definition)).toBe(false);
    expect(isWallFaceMountable(occ.definition)).toBe(false);

    const model = runCmds([
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [{ wallId: "w-south", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 }, thicknessMm: 152.4, heightMm: 3048 }],
        openings: [],
        casework: [],
        rooms: [],
      },
      {
        type: "create_view",
        viewId: "v-e101",
        name: "E101",
        viewType: "floor_plan",
        crop: { min: { x: -2 * FT, y: -2 * FT }, max: { x: 22 * FT, y: 12 * FT } },
        props: { level: "Level 1", scale: 96, discipline: "electrical" },
      },
    ]);

    const view = model.elements["v-e101"];
    if (view?.kind !== "view") throw new Error("expected view");
    const { frame } = buildViewScene(model, "v-e101");
    const vop = viewOnPaper(model, view, frame);

    // Pointer inside room near south wall -> snaps flush to north (interior) finish face at y = +3" (76.2 mm), rot 0.
    const paper = modelToPaperPoint(vop, { x: 5 * FT, y: 0.5 * FT, z: 457.2 });
    const snapped = drawingPlacementTarget(model, vop, paper, 457.2, undefined, { wallSnap: true });
    expect(snapped.ok).toBe(true);
    if (!snapped.ok) return;
    expect(snapped.target.host).toEqual({ kind: "wall_face", elementId: "w-south", stationMm: 5 * FT, side: 1 });
    expect(snapped.target.position.y).toBeCloseTo(76.2, 1);
    expect(snapped.target.rotationDeg).toBe(0);

    const cmd = drawingPlacementCommand(
      { kind: "new", typeId: duplex.id, definition: duplex.definition, inModel: false, heightMm: 457.2, rotationDeg: 90 },
      snapped.target,
      "p-ui-snap",
    );
    expect(cmd.type === "place_part" && cmd.host?.kind === "wall_face").toBe(true);
    expect(cmd.type === "place_part" && cmd.rotationDeg).toBe(0);
  });
});

describe("native wall opening snaps", () => {
  const commands: Command[] = [
    { type: "create_level", levelId: "level", name: "Upper", elevationMm: 3600 },
    { type: "add_architecture", levelId: "level", rooms: [], casework: [],
      walls: [{ wallId: "wall", start: { x: 0, y: 0 }, end: { x: 7000, y: 0 }, thicknessMm: 160, heightMm: 3000 }],
      openings: [
        { openingId: "door", wallId: "wall", kind: "door", offsetMm: 2000, widthMm: 900, heightMm: 2100 },
        { openingId: "window", wallId: "wall", kind: "window", offsetMm: 4000, widthMm: 1100, heightMm: 1200 },
      ] },
    { type: "create_view", viewId: "plan", name: "Upper plan", viewType: "floor_plan",
      crop: { min: { x: -500, y: -500 }, max: { x: 7500, y: 4000 } },
      props: { level: "Upper", scale: 96 } },
  ];
  const model = runCmds(commands);
  const duplex = builtinPartType("builtin:duplex-receptacle@1")!;
  const placed = runCmds([...commands, ...[1000, 3000].map((stationMm, i): Command => ({
    type: "place_part", partId: "p" + i, typeId: duplex.id, ...(i ? {} : { partType: duplex.definition }),
    levelId: "level", offsetMm: 450, position: { x: stationMm, y: 80 },
    host: { kind: "wall_face", elementId: "wall", stationMm, side: 1 },
  }))]);
  const move = (ids: string[], x: number, y = 0, dzMm = 0) => withUpgradePolicy(() => true, () =>
    executeCommand(placed, { type: "move_elements", ids, delta: { x, y }, dzMm }));

  it("skips both faces of a doorway, choosing another nearby solid face when possible", () => {
    for (const y of [-100, 100]) expect(nearestWallFace(model, "level", { x: 2000, y })).toBeNull();
    expect(nearestWallFace(model, "level", { x: 1450, y: 100 })?.wallId).toBe("wall");
    const nearby = runCmds([...commands, { type: "add_architecture", levelId: "level", rooms: [], casework: [], openings: [],
      walls: [{ wallId: "other", start: { x: 0, y: 500 }, end: { x: 7000, y: 500 }, thicknessMm: 160, heightMm: 3000 }] }]);
    expect(nearestWallFace(nearby, "level", { x: 2000, y: 100 })?.wallId).toBe("other");
  });

  it("uses actual insertion height on a plan, including below a sill and above a door", () => {
    const view = model.elements.plan;
    if (view?.kind !== "view") throw new Error("missing plan");
    const vop = viewOnPaper(model, view, buildViewScene(model, "plan").frame);
    const target = (x: number, height: number, wallSnap = true) => drawingPlacementTarget(model, vop,
      modelToPaperPoint(vop, { x, y: 110, z: 3600 + height }), height, undefined, { wallSnap });
    expect(target(4000, 1200)).toMatchObject({ ok: false, reason: expect.stringContaining("opening") });
    expect(target(2000, 450)).toMatchObject({ ok: false });
    expect(target(4000, 450)).toMatchObject({ ok: true, target: { host: { elementId: "wall" } } });
    expect(target(2000, 2350)).toMatchObject({ ok: true, target: { host: { elementId: "wall" } } });
    expect(target(2000, 450, false)).toMatchObject({ ok: true });
  });

  it("uses the new doorway position when the opening and part slide together in either order", () => {
    for (const ids of [["p0", "p1", "door"], ["door", "p0", "p1"]]) {
      const moved = move(ids, 1000);
      expect(moved).toMatchObject({ ok: true, model: { elements: {
        p0: { host: { stationMm: 2000 } }, p1: { host: { stationMm: 4000 } }, door: { offset: 3000 },
      } } });
      if (!moved.ok) throw new Error(moved.error.message);
      // The draft and committed revision can share hosted ids but not their geometry.
      for (const x of [2000, 3000]) {
        const at = { x, y: 100 };
        expect(nearestWallFace(moved.model, "level", at) === null).toBe(x === 3000);
        expect(nearestWallFace(placed, "level", at) === null).toBe(x === 2000);
      }
    }
  });

  it("previews a drag below a window and refuses a blocked group move without silently dropping a host", () => {
    expect(dragWallFace(placed, ["p1"], { x: 1000, y: 0 })?.host.kind).toBe("wall_face");
    expect(dragWallFace(placed, ["p0"], { x: 1000, y: 0 })).toBeNull();
    expect(move(["p1", "p0"], 1000)).toMatchObject({ ok: false, error: { code: "outside_host" } });
    expect(move(["p1"], 1000, 0, 750)).toMatchObject({ ok: false, error: { code: "outside_host" } });
    expect(move(["p0", "p1"], 200)).toMatchObject({ ok: true, model: { elements: {
      p0: { host: { stationMm: 1200 } }, p1: { host: { stationMm: 3200 } },
    } } });
    const far = move(["p0"], 1000, 900);
    if (!far.ok || far.model.elements.p0?.kind !== "part") throw new Error("expected free move");
    expect(far.model.elements.p0.host).toBeUndefined();
  });

  it("keeps an old floor switchboard at the free drag position when the move is saved", () => {
    const board = builtinPartType("builtin:switchboard-800-480-square-d-qed-2-800-a-combination@1")!;
    const { hosting, ...old } = board.definition;
    expect(hosting).toBe("floor");
    expect(isWallFaceMountable(old)).toBe(true);
    const setup: Command[] = [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "add_architecture", levelId: "L1", walls: [{ wallId: "w", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 }, thicknessMm: 150, heightMm: 3000 }], openings: [], casework: [], rooms: [] },
      { type: "place_part", partId: "p", typeId: board.id, partType: old, levelId: "L1", position: { x: 2000, y: 1500 } },
    ];
    const delta = { x: 100, y: -1200 };
    const placed = runCmds(setup);
    expect(nearestWallFace(placed, "L1", { x: 2100, y: 300 })?.wallId).toBe("w");
    expect(dragWallFace(placed, ["p"], delta)).toBeNull();
    const result = withUpgradePolicy(() => true, () => executeCommand(placed, { type: "move_elements", ids: ["p"], delta }));
    if (!result.ok) throw new Error(result.error.message);
    const moved = result.model.elements.p;
    if (moved?.kind !== "part") throw new Error("missing switchboard");
    expect(moved.position).toEqual({ x: 2100, y: 300 });
    expect(moved.host).toBeUndefined();
    expect(result.model.elements[board.id]).toEqual(placed.elements[board.id]);
  });

  it.each(["wall_face", "linked_wall_face"] as const)("previews the saved %s on an old floor switchboard until the drag leaves the wall", (kind) => {
    const board = builtinPartType("builtin:switchboard-800-480-square-d-qed-2-800-a-combination@1")!;
    const { hosting: _said, ...old } = board.definition;
    const setup: Command[] = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }];
    if (kind === "wall_face") setup.push({
      type: "add_architecture", levelId: "L1", openings: [], casework: [], rooms: [],
      walls: [{ wallId: "w", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 }, thicknessMm: 150, heightMm: 3000 }],
    });
    // The linked face survives without a loaded IFC. Its saved offset still applies.
    const host = kind === "wall_face"
      ? { kind, elementId: "w", stationMm: 2000, side: 1 } as const
      : { kind, linkedModelId: "arch", globalId: "partition", start: { x: 0, y: 100 }, end: { x: 8000, y: 100 }, stationMm: 2000, side: 1, faceOffsetMm: 25 } as const;
    const y = kind === "wall_face" ? 75 : 125;
    setup.push({ type: "place_part", partId: "p", typeId: board.id, partType: old, levelId: "L1", position: { x: 2000, y }, host });
    const placed = runCmds(setup);
    const delta = { x: 100, y: 300 - y };
    const expected = { host: { ...host, stationMm: 2100 }, position: { x: 2100, y }, rotationDeg: 0 };
    const preview = dragWallFace(placed, ["p"], delta);
    expect(preview).toMatchObject(expected);
    if (!preview) throw new Error("missing wall preview");
    const saved = runCmds([...setup, { type: "set_part_host", ids: ["p"], host: preview.host }]);
    expect(saved.elements.p).toMatchObject(expected);
    expect(runCmds([...setup, { type: "move_elements", ids: ["p"], delta }]).elements.p).toMatchObject(expected);
    expect(saved.elements[board.id]).toEqual(placed.elements[board.id]);
    const away = { x: 100, y: 900 };
    expect(dragWallFace(placed, ["p"], away)).toBeNull();
    const free = runCmds([...setup, { type: "move_elements", ids: ["p"], delta: away }]).elements.p;
    expect(free).toMatchObject({ position: { x: 2100, y: y + 900 } });
    expect(free).not.toHaveProperty("host");
  });

  it("a person's drag puts an old wall box on the wall, as it does a new one", () => {
    // Saved before the library said "wall_face", and its shape alone doesn't say so.
    const box = builtinPartType("builtin:junction-box-4sq@1")!;
    const { hosting: _said, ...old } = box.definition;
    const drag = (typeId: string, partType: typeof box.definition) => dragWallFace(runCmds([
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "add_architecture", levelId: "L1", walls: [{ wallId: "w", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, thicknessMm: 160, heightMm: 3000 }], openings: [], casework: [], rooms: [] },
      { type: "place_part", partId: "p", typeId, partType, levelId: "L1", position: { x: 2000, y: 1500 }, offsetMm: 1200 },
    ]), ["p"], { x: 0, y: -1390 });
    expect(isWallFaceMountable(old)).toBe(false);
    expect(drag(box.id, old)).toMatchObject({ host: { kind: "wall_face", elementId: "w" } });
    expect(drag(box.id, old)).toEqual(drag(box.id, box.definition));
    // A firm's own blank type is still left where it is dropped.
    expect(drag("firm:box", old)).toBeNull();
  });

  it("snaps plan placement and drag onto a free wall end and onto a joined outer corner (#4527)", () => {
    const duplex = builtinPartType("builtin:duplex-receptacle@1")!;
    const model = runCmds([
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      {
        type: "add_architecture",
        levelId: "L1",
        walls: [
          { wallId: "w-east", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 150, heightMm: 3000 },
          { wallId: "w-north", start: { x: 0, y: 0 }, end: { x: 0, y: 3000 }, thicknessMm: 200, heightMm: 3000 },
        ],
        openings: [],
        casework: [],
        rooms: [],
      },
      {
        type: "create_view",
        viewId: "v-plan",
        name: "Plan",
        viewType: "floor_plan",
        crop: { min: { x: -1000, y: -1000 }, max: { x: 5000, y: 4000 } },
        props: { level: "Level 1", scale: 96 },
      },
      {
        type: "place_part",
        partId: "p-drag",
        typeId: duplex.id,
        partType: duplex.definition,
        levelId: "L1",
        position: { x: 3800, y: 75 },
        offsetMm: 450,
        host: { kind: "wall_face", elementId: "w-east", stationMm: 3800, side: 1 },
      },
    ]);
    const view = model.elements["v-plan"];
    if (view?.kind !== "view") throw new Error("missing view");
    const vop = viewOnPaper(model, view, buildViewScene(model, "v-plan").frame);

    // Placement near free east end snaps to wall end face (side: "end").
    const endSnap = drawingPlacementTarget(model, vop, modelToPaperPoint(vop, { x: 4030, y: 5, z: 450 }), 450, undefined, { wallSnap: true });
    expect(endSnap.ok).toBe(true);
    if (endSnap.ok) {
      expect(endSnap.target.host).toEqual({ kind: "wall_face", elementId: "w-east", stationMm: 0, side: "end" });
      expect(endSnap.target.position).toEqual({ x: 4000, y: 0 });
      expect(endSnap.target.rotationDeg).toBe(270);
    }

    // Placement on the joined outer corner stretch snaps to negative station on side -1.
    const cornerSnap = drawingPlacementTarget(model, vop, modelToPaperPoint(vop, { x: -60, y: -95, z: 450 }), 450, undefined, { wallSnap: true });
    expect(cornerSnap.ok).toBe(true);
    if (cornerSnap.ok) {
      expect(cornerSnap.target.host).toEqual({ kind: "wall_face", elementId: "w-east", stationMm: -60, side: -1 });
      expect(cornerSnap.target.position).toEqual({ x: -60, y: -75 });
      expect(cornerSnap.target.rotationDeg).toBe(180);
    }

    // Dragging an existing wall-mounted part around the free end previews the wall-end host.
    const dragged = dragWallFace(model, ["p-drag"], { x: 230, y: -75 }, vop);
    expect(dragged).toMatchObject({
      label: "wall end",
      host: { kind: "wall_face", elementId: "w-east", stationMm: 0, side: "end" },
      position: { x: 4000, y: 0 },
      rotationDeg: 270,
    });
  });
});
