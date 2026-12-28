/**
 * @jest-environment node
 *
 * #2325: copy a straight wall and the doors and windows chosen in it to
 * another level with `copy_to_levels`. Before, a wall or an opening was "a
 * kind it can't copy" and an agent drew each wall again by hand.
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  openingSillMm,
  planCopyToLevels,
  validateModel,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type CopyToLevels,
  type ModelState,
  type Opening,
  type Revision,
  type Wall,
} from "../src";

const allowAll = <T>(fn: () => T): T => withUpgradePolicy(() => true, fn);

function run(m: ModelState, c: Command): ModelState {
  const r = allowAll(() => executeCommand(m, c));
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}

function refused(m: ModelState, c: Command): string {
  const r = allowAll(() => executeCommand(m, c));
  if (r.ok) throw new Error(`expected ${c.type} to be refused`);
  return r.error.message;
}

/** Level 1 (0) and Level 2 (3.6 m). On Level 1: wall w-1a-north, 6 m long, with door d-1a-1, window win-1a-1 (850 sill) and window win-1a-2. */
function floor(): ModelState {
  let m: ModelState = { modelId: "copy-walls", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const steps: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 },
    { type: "create_element", elementId: "w-1a-north", kind: "wall", levelId: "L1", label: "1A-W1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 }, baseOffsetMm: 0 },
    { type: "create_hosted", elementId: "d-1a-1", kind: "opening", openingType: "door", hostId: "w-1a-north", s: 1500, side: 1, mark: "1A-D1", size: { widthMm: 900, heightMm: 2100 } },
    { type: "create_hosted", elementId: "win-1a-1", kind: "opening", openingType: "window", hostId: "w-1a-north", s: 3600, side: 1, mark: "1A-W1", size: { widthMm: 1200, heightMm: 1200 }, values: { "opening.sill_mm": 850 } },
    { type: "create_hosted", elementId: "win-1a-2", kind: "opening", openingType: "window", hostId: "w-1a-north", s: 5200, side: 1, mark: "1A-W2", size: { widthMm: 800, heightMm: 1000 } },
  ] as Command[];
  for (const step of steps) m = run(m, step);
  return m;
}

const copyCmd = (ids: readonly string[], extra: Partial<CopyToLevels> = {}): CopyToLevels =>
  ({ type: "copy_to_levels", ids: [...ids], fromToken: "1a", targets: [{ levelId: "L2", token: "2a" }], ...extra });

function patched(m: ModelState, id: string, patch: Partial<Wall> | Partial<Opening>): ModelState {
  return { ...m, elements: { ...m.elements, [id]: { ...(m.elements[id] as BimElement), ...patch } as BimElement } };
}

describe("copy_to_levels walls and openings (#2325)", () => {
  it("copies a wall with its chosen door and window: same line, type and height, same station and sill, no marks", () => {
    const m = floor();
    expect(validateModel(m)).toEqual([]);
    const ids = ["w-1a-north", "d-1a-1", "win-1a-1"];
    const next = run(m, copyCmd(ids));
    const src = m.elements["w-1a-north"] as Wall;
    const wall = next.elements["w-2a-north"] as Wall;
    expect(wall.kind).toBe("wall");
    expect(wall.placement).toMatchObject({ kind: "line", levelId: "L2", start: src.start, end: src.end, startOffsetMm: 0, endOffsetMm: 0 });
    expect([wall.start, wall.end, wall.thickness, wall.height, wall.wallType, wall.typeId]).toEqual([src.start, src.end, src.thickness, src.height, src.wallType, src.typeId]);
    expect(wall.values?.["mark"]).toBeUndefined();
    const door = next.elements["d-2a-1"] as Opening;
    const window = next.elements["win-2a-1"] as Opening;
    expect([door.hostId, door.offset, door.width, door.height, door.mark]).toEqual(["w-2a-north", 1500, 900, 2100, ""]);
    expect([window.hostId, window.offset, window.mark]).toEqual(["w-2a-north", 3600, ""]);
    expect(openingSillMm(window, next.elements)).toBe(850);
    expect(window.position).toEqual((m.elements["win-1a-1"] as Opening).position);
    expect(next.elements["win-2a-2"]).toBeUndefined();
    // The originals are untouched.
    expect(next.elements["w-1a-north"]).toEqual(m.elements["w-1a-north"]);
    expect(validateModel(next)).toEqual([]);
  });

  it("tracks the type supplying the window sill and preserves that live inheritance", () => {
    let m = run(floor(), { type: "create_element_type", typeId: "high", name: "High sill", forKinds: ["opening"], values: { "opening.sill_mm": 1250 } } as Command);
    m = run(m, { type: "set_element_type", elementIds: ["win-1a-2"], typeId: "high" } as Command);
    const command = copyCmd(["win-1a-2", "w-1a-north"]);
    const plan = allowAll(() => planCopyToLevels(m, command));
    expect(plan.copies[0]?.openings[0]).toMatchObject({ stationMm: 5200, sillMm: 1250, hostId: "w-2a-north" });
    const edit = allowAll(() => executeCommand(m, command));
    if (!edit.ok) throw new Error(edit.error.message);
    const copy = edit.model.elements["win-2a-2"] as Opening;
    expect(copy.typeId).toBe("high");
    expect(copy.values?.["opening.sill_mm"]).toBeUndefined();
    expect(openingSillMm(copy, edit.model.elements)).toBe(1250);
    expect(edit.readSet["high"]).toBe(m.elements["high"]?.version);
  });

  it("refuses an unknown opening instead of treating it as a door or window", () => {
    const m = patched(floor(), "d-1a-1", { openingType: "future_opening" });
    expect(refused(m, copyCmd(["w-1a-north", "d-1a-1"]))).toMatch(/doors and windows/);
  });

  it("rewires an end only if the receiving wall is copied too, keeping the source intact", () => {
    let m = run(floor(), { type: "create_element", elementId: "w-1a-west", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 6000 } } } as Command);
    const target = { wallId: "w-1a-west", part: "start" };
    m = run(m, { type: "set_wall_end_attachment", wallId: "w-1a-north", end: "start", target } as Command);
    const single = allowAll(() => planCopyToLevels(m, copyCmd(["w-1a-north"])));
    expect(single.copies[0]?.detached).toEqual([{ copyId: "w-2a-north", field: "endAttachment", was: target.wallId }]);
    expect(single.records[0]).not.toHaveProperty("endAttachments");
    const both = run(m, copyCmd(["w-1a-north", "w-1a-west"]));
    expect(both.elements["w-2a-north"]).toHaveProperty("endAttachments.start", { ...target, wallId: "w-2a-west" });
    expect(both.elements["w-1a-north"]).toHaveProperty("endAttachments.start", target);
    expect(validateModel(both)).toEqual([]);
  });

  it("plans what the edit writes and lists what stays behind", () => {
    const m = floor();
    const command = copyCmd(["w-1a-north", "d-1a-1", "win-1a-1"]);
    const plan = allowAll(() => planCopyToLevels(m, command));
    expect(plan.copies[0]?.openings).toEqual([
      { sourceId: "d-1a-1", copyId: "d-2a-1", hostId: "w-2a-north", openingType: "door", stationMm: 1500, sillMm: 0 },
      { sourceId: "win-1a-1", copyId: "win-2a-1", hostId: "w-2a-north", openingType: "window", stationMm: 3600, sillMm: 850 },
    ]);
    expect(plan.leftBehind).toEqual([expect.objectContaining({ id: "win-1a-2", kind: "unselected_opening", sourceId: "w-1a-north" })]);
    const next = run(m, command);
    for (const record of plan.records) expect(next.elements[record.id]).toMatchObject({ kind: record.kind, id: record.id });
  });

  it("renumbers the wall's and openings' marks with the level token when asked", () => {
    const next = run(floor(), copyCmd(["w-1a-north", "d-1a-1"], { marks: "renumber" }));
    expect((next.elements["w-2a-north"] as Wall).values?.["mark"]).toBe("2A-W1");
    expect((next.elements["d-2a-1"] as Opening).mark).toBe("2A-D1");
  });

  it("refuses an opening whose wall isn't copied", () => {
    expect(refused(floor(), copyCmd(["d-1a-1"]))).toMatch(/sits in w-1a-north, which isn't being copied; add its wall/);
  });

  it("refuses a wall that isn't straight, or has an attached top", () => {
    const m = floor();
    const wall = m.elements["w-1a-north"] as Wall;
    const line = wall.placement as Extract<Wall["placement"], { kind: "line" }>;
    expect(refused(patched(m, wall.id, { placement: { ...line, endOffsetMm: 300 } }), copyCmd([wall.id]))).toMatch(/sloped or stepped/);
    expect(refused(patched(m, wall.id, { bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 0, topMm: 2500 }] }), copyCmd([wall.id]))).toMatch(/sloped or stepped/);
    expect(refused(patched(m, wall.id, { placement: { ...line, topLevelId: "L2" as Wall["id"] } }), copyCmd([wall.id]))).toMatch(/top or base attached/);
    expect(refused(patched(m, wall.id, { placement: { ...line, topSurface: { to: "structure" } } }), copyCmd([wall.id]))).toMatch(/top or base attached/);
  });

  it("refuses a wall or opening with a phase, a construction stage or a linked source", () => {
    const m = floor();
    expect(refused(patched(m, "w-1a-north", { phaseCreated: "existing" }), copyCmd(["w-1a-north"]))).toMatch(/has a phase/);
    expect(refused(patched(m, "d-1a-1", { phaseDemolished: "demo" }), copyCmd(["w-1a-north", "d-1a-1"]))).toMatch(/door 1A-D1 \(d-1a-1\) has a phase/);
    expect(refused(patched(m, "w-1a-north", { constructionStageId: "stage-1" }), copyCmd(["w-1a-north"]))).toMatch(/construction stage stage-1/);
    const linked = { provenance: { linkedCopy: { linkId: "lnk", sourceKey: "x" } } } as unknown as Partial<Wall>;
    expect(refused(patched(m, "w-1a-north", linked), copyCmd(["w-1a-north"]))).toMatch(/linked copy/);
  });

  it("refuses a new id that already exists and a wall already on the same line upstairs", () => {
    const m = floor();
    expect(refused(m, copyCmd(["w-1a-north"], { targets: [{ levelId: "L2", idMap: { "w-1a-north": "d-1a-1" } }] }))).toMatch(/d-1a-1 already exists/);
    const upstairs = run(m, { type: "create_element", elementId: "w-2-other", kind: "wall", levelId: "L2", placement: { kind: "line", start: { x: 4000, y: 0 }, end: { x: 9000, y: 0 } } } as Command);
    expect(refused(upstairs, copyCmd(["w-1a-north"]))).toMatch(/w-2-other is already on wall w-1a-north's line on Level 2/);
    // A wall beside the line, or only touching its end, is fine.
    const beside = run(m, { type: "create_element", elementId: "w-2-beside", kind: "wall", levelId: "L2", placement: { kind: "line", start: { x: 6000, y: 0 }, end: { x: 9000, y: 0 } } } as Command);
    expect(run(beside, copyCmd(["w-1a-north"])).elements["w-2a-north"]).toBeDefined();
  });

  it("checks a legacy target wall by its partition level when no placement was saved", () => {
    const upstairs = run(floor(), {
      type: "create_element", elementId: "older", kind: "wall", levelId: "L2",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    } as Command);
    const partition = { level: "Level 2", zone: "", discipline: "architecture" };
    const legacy = patched(upstairs, "older", { placement: undefined, partition });
    const command = copyCmd(["w-1a-north"]);
    expect(refused(legacy, command)).toMatch(/older is already on wall w-1a-north's line on Level 2/);
    const stale = patched(upstairs, "older", { partition: { ...partition, level: "Level 1" } });
    expect(refused(stale, command)).toMatch(/line on Level 2/);
  });

  it("checks the straight pieces of a target path, never its chord", () => {
    const start = { x: 0, y: 0 }, end = { x: 6000, y: 0 };
    const m = run(floor(), { type: "create_element", elementId: "other", kind: "wall", levelId: "L2", placement: { kind: "line", start, end } } as Command);
    const path = (segments: readonly unknown[]) => run(m, {
      type: "set_element_placement", elementId: "other",
      placement: { kind: "path", levelId: "L2", start, segments, offsetMm: 0, lateral: "center" },
    } as Command);
    const command = copyCmd(["w-1a-north"]);
    const bent = path([{ kind: "line", to: end }, { kind: "line", to: { x: 6000, y: 3000 } }]);
    expect(refused(bent, command)).toMatch(/other is already on wall w-1a-north's line/);
    const arc = path([{ kind: "arc", to: end, bulge: 1 }]);
    expect(run(arc, command).elements["w-2a-north"]).toBeDefined();
  });

  it("keeps copies in General even when the source group is active at commit", () => {
    let m = run(floor(), { type: "create_group", groupId: "grp-core", name: "Core" });
    const ids = ["w-1a-north", "d-1a-1"];
    m = run(m, { type: "assign_elements_to_group", ids, groupId: "grp-core" });
    m = run(m, { type: "set_active_group", groupId: "grp-core" });
    const cmd = copyCmd(ids);
    const plan = allowAll(() => planCopyToLevels(m, cmd));
    expect(plan.leftBehind.filter((row) => row.kind === "group").map(row => row.sourceId).sort()).toEqual([...ids].sort());
    const copied = run(m, cmd);
    for (const id of ids) {
      expect(copied.elements[id]).toMatchObject({ groupId: "grp-core" });
      const copyId = id.replace("1a", "2a");
      expect(plan.records.find(record => record.id === copyId)).toMatchObject({ groupId: "grp-general" });
      expect(copied.elements[copyId]).toMatchObject({ groupId: "grp-general" });
    }
    expect(validateModel(copied)).toEqual(validateModel(m));
  });

  it("leaves the wall mount, door tag and group on the source and starts the copy in General", () => {
    let m = floor();
    const setup: Command[] = [
      { type: "create_group", groupId: "grp-core", name: "Core" },
      { type: "assign_elements_to_group", ids: ["w-1a-north"], groupId: "grp-core" },
      { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } },
      { type: "add_drawing_item", itemId: "door-tag", ownerId: "plan", shape: "tag", points: [{ x: 1500, y: 1000 }], tag: { elementId: "d-1a-1", template: "mark", leader: true } },
      {
        type: "place_part", partId: "mounted", typeId: "indicator", levelId: "L1", position: { x: 0, y: 0 }, mark: "S1", offsetMm: 1200,
        host: { kind: "wall_face", elementId: "w-1a-north", stationMm: 500, side: -1 },
        partType: {
          familyName: "Indicator", typeName: "Flush", category: "generic", hosting: "wall_face",
          typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, -20, 0], size: [80, 40, 100] }],
          symbol: [{ kind: "rect", center: [0, 0], size: [80, 40], pen: "medium" }], tagFields: ["mark"], source: { kind: "script" },
        },
      },
    ] as Command[];
    for (const step of setup) m = run(m, step);
    const plan = allowAll(() => planCopyToLevels(m, copyCmd(["w-1a-north", "d-1a-1", "win-1a-1", "win-1a-2"])));
    expect(plan.leftBehind.map(({ id, kind, sourceId }) => [id, kind, sourceId])).toEqual([
      ["mounted", "wall_mounted_part", "w-1a-north"],
      ["grp-core", "group", "w-1a-north"],
      ["door-tag", "drawing_tag", "d-1a-1"],
    ]);
    expect((plan.records.find((r) => r.id === "w-2a-north") as Wall).groupId).toBeUndefined();
  });
});
