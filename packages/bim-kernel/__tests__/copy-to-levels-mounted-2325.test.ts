/**
 * @jest-environment node
 *
 * #2325 later step 2: a part mounted on a wall goes with the wall when both
 * are copied to another level with `copy_to_levels`. Before, the copy dropped
 * its host and listed it as detached, so the copy stood loose beside the
 * wall's copy instead of on it.
 */
import {
  DEFAULT_SETTINGS,
  executeCommand,
  planCopyToLevels,
  validateModel,
  withUpgradePolicy,
  type Command,
  type CopyToLevels,
  type ModelState,
  type PartInstance,
  type Revision,
} from "../src";

const allowAll = <T>(fn: () => T): T => withUpgradePolicy(() => true, fn);

function run(m: ModelState, c: Command): ModelState {
  const r = allowAll(() => executeCommand(m, c));
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}

const partType = {
  familyName: "Indicator", typeName: "Flush", category: "generic", hosting: "wall_face",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, -20, 0], size: [80, 40, 100] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [80, 40], pen: "medium" }], tagFields: ["mark"], source: { kind: "script" },
};

/** Level 1 and Level 2. On Level 1: wall w-1a-north (6 m) with a door, a switch s-1a-1 on its left face and a sounder s-1a-2 on its right face. */
function floor(): ModelState {
  let m: ModelState = { modelId: "copy-mounted", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const steps = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 },
    { type: "create_element", elementId: "w-1a-north", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 }, baseOffsetMm: 0 },
    { type: "create_hosted", elementId: "d-1a-1", kind: "opening", openingType: "door", hostId: "w-1a-north", s: 1500, side: 1, mark: "1A-D1", size: { widthMm: 900, heightMm: 2100 } },
    { type: "place_part", partId: "s-1a-1", typeId: "indicator", levelId: "L1", position: { x: 2200, y: 100 }, mark: "1A-S1", offsetMm: 1200, host: { kind: "wall_face", elementId: "w-1a-north", stationMm: 2200, side: 1 }, partType },
    { type: "place_part", partId: "s-1a-2", typeId: "indicator", levelId: "L1", position: { x: 4000, y: -100 }, mark: "1A-S2", offsetMm: 2300, host: { kind: "wall_face", elementId: "w-1a-north", stationMm: 4000, side: -1 } },
  ] as Command[];
  for (const step of steps) m = run(m, step);
  return m;
}

const copyCmd = (ids: readonly string[], extra: Partial<CopyToLevels> = {}): CopyToLevels =>
  ({ type: "copy_to_levels", ids: [...ids], fromToken: "1a", targets: [{ levelId: "L2", token: "2a" }], ...extra });

describe("copy_to_levels wall-mounted parts (#2325)", () => {
  it("mounts a chosen part on the wall's copy at the same station, face and height", () => {
    const m = floor();
    expect(validateModel(m)).toEqual([]);
    const command = copyCmd(["w-1a-north", "d-1a-1", "s-1a-1"]);
    const plan = allowAll(() => planCopyToLevels(m, command));
    expect(plan.copies[0]?.mountedParts).toEqual([
      { sourceId: "s-1a-1", copyId: "s-2a-1", hostId: "w-2a-north", mount: "wall_face", stationMm: 2200, side: 1, offsetMm: 1200 },
    ]);
    expect(plan.copies[0]?.detached).toEqual([]);
    // The part not chosen stays behind, and says how to bring it.
    expect(plan.leftBehind).toEqual([
      expect.objectContaining({ id: "s-1a-2", kind: "wall_mounted_part", sourceId: "w-1a-north", reason: expect.stringMatching(/wasn't chosen; list it with the wall/) }),
    ]);
    const edit = allowAll(() => executeCommand(m, command));
    if (!edit.ok) throw new Error(edit.error.message);
    expect(edit.summary).toContain("Kept 1 wall-mounted part on the copied walls");
    const next = edit.model;
    const src = m.elements["s-1a-1"] as PartInstance;
    const copy = next.elements["s-2a-1"] as PartInstance;
    expect(copy.host).toEqual({ kind: "wall_face", elementId: "w-2a-north", stationMm: 2200, side: 1 });
    expect([copy.levelId, copy.offsetMm, copy.rotationDeg, copy.typeId, copy.mark]).toEqual(["L2", src.offsetMm, src.rotationDeg, src.typeId, ""]);
    expect(copy.position).toEqual(src.position);
    // The original stays on the original wall.
    expect(next.elements["s-1a-1"]).toEqual(src);
    expect(next.elements["s-2a-2"]).toBeUndefined();
    expect(validateModel({ ...next, revision: (m.revision + 1) as Revision })).toEqual([]);
  });

  it("copies both faces' parts, and the copies move with the wall's copy", () => {
    const m = floor();
    let next = run(m, copyCmd(["w-1a-north", "s-1a-1", "s-1a-2"]));
    expect((next.elements["s-2a-2"] as PartInstance).host).toEqual({ kind: "wall_face", elementId: "w-2a-north", stationMm: 4000, side: -1 });
    next = run(next, { type: "move_elements", ids: ["w-2a-north"], delta: { x: 0, y: 500 } } as Command);
    expect((next.elements["s-2a-1"] as PartInstance).position.y - (m.elements["s-1a-1"] as PartInstance).position.y).toBeCloseTo(500, 3);
    // The source part didn't move.
    expect((next.elements["s-1a-1"] as PartInstance).position).toEqual((m.elements["s-1a-1"] as PartInstance).position);
  });

  it("still detaches a mounted part copied without its wall", () => {
    const plan = allowAll(() => planCopyToLevels(floor(), copyCmd(["s-1a-1"])));
    expect(plan.copies[0]?.mountedParts).toEqual([]);
    expect(plan.copies[0]?.detached).toEqual([{ copyId: "s-2a-1", field: "host", was: "w-1a-north" }]);
    expect(plan.records[0]).not.toHaveProperty("host");
  });

  it("renumbers a mounted part's mark with the level token when asked", () => {
    const next = run(floor(), copyCmd(["w-1a-north", "s-1a-1"], { marks: "renumber" }));
    expect((next.elements["s-2a-1"] as PartInstance).mark).toBe("2A-S1");
  });
});
