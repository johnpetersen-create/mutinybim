/**
 * @jest-environment node
 *
 * #2325, second step: copy several joined walls to other levels in one
 * `copy_to_levels`. Joins are derived from plan lines, so the copies' corners
 * and tees join again on each target; the plan says, per copied end, which
 * source joins came across (`rewired`), which were lost because the other
 * wall stays behind, and which walls already on the target a copy now meets.
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  canonicalJson,
  executeCommand,
  planCommit,
  type Changeset,
  lineJoinsOf,
  planCopyToLevels,
  validateModel,
  withUpgradePolicy,
  type Command,
  type CopyToLevels,
  type ModelState,
  type Revision,
  type Wall,
} from "../src";

const allowAll = <T>(fn: () => T): T => withUpgradePolicy(() => true, fn);

function run(m: ModelState, c: Command): ModelState {
  const r = allowAll(() => executeCommand(m, c));
  if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}

const wall = (elementId: string, levelId: string, x0: number, y0: number, x1: number, y1: number, values?: Record<string, boolean>): Command =>
  ({ type: "create_element", elementId, kind: "wall", levelId, placement: { kind: "line", start: { x: x0, y: y0 }, end: { x: x1, y: y1 } }, size: { thicknessMm: 200, heightMm: 3000 }, ...(values ? { values } : {}) }) as Command;

/**
 * Level 1: a U of walls, north → east → south (two corners), and a short
 * wall teeing into the south wall from inside. Level 2 already has a wall
 * running north from where the north wall starts. Level 3 is empty.
 */
function floors(): ModelState {
  let m: ModelState = { modelId: "copy-joined-walls", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const steps: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command,
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 } as Command,
    { type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 7200 } as Command,
    wall("w-1j-n", "L1", 0, 0, 6000, 0),
    wall("w-1j-e", "L1", 6000, 0, 6000, 4000),
    wall("w-1j-s", "L1", 6000, 4000, 0, 4000),
    wall("w-1j-t", "L1", 3000, 4000, 3000, 2000),
    wall("w-2j-core", "L2", 0, 0, 0, 2000),
  ];
  for (const step of steps) m = run(m, step);
  return m;
}

const SET = ["w-1j-n", "w-1j-e", "w-1j-s"];
const copyCmd = (ids: readonly string[], targets: CopyToLevels["targets"] = [{ levelId: "L2", token: "2j" }]): CopyToLevels =>
  ({ type: "copy_to_levels", ids: [...ids], fromToken: "1j", targets: [...targets] });

const endOf = (plan: ReturnType<typeof planCopyToLevels>, level: number, copyId: string, end: "start" | "end") =>
  plan.copies[level]?.wallEnds.find((e) => e.copyId === copyId && e.end === end);

describe("copy_to_levels several joined walls (#2325)", () => {
  it("joins the copies' corners again on every target and reports each end", () => {
    const m = floors();
    expect(validateModel(m)).toEqual([]);
    const command = copyCmd(SET, [{ levelId: "L2", token: "2j" }, { levelId: "L3", token: "3j" }]);
    const plan = allowAll(() => planCopyToLevels(m, command));
    for (const [i, t] of [[0, "2j"], [1, "3j"]] as const) {
      expect(endOf(plan, i, `w-${t}-n`, "end")).toMatchObject({ sourceId: "w-1j-n", rewired: [`w-${t}-e`], lost: [], met: [] });
      expect(endOf(plan, i, `w-${t}-e`, "start")).toMatchObject({ rewired: [`w-${t}-n`], lost: [], met: [] });
      expect(endOf(plan, i, `w-${t}-e`, "end")).toMatchObject({ rewired: [`w-${t}-s`] });
      expect(endOf(plan, i, `w-${t}-s`, "start")).toMatchObject({ rewired: [`w-${t}-e`] });
      // The south wall's far end meets nothing on either level.
      expect(endOf(plan, i, `w-${t}-s`, "end")).toBeUndefined();
    }
    // Each corner keeps the style it had at the source.
    for (const e of plan.copies.flatMap((c) => c.wallEnds).filter((e) => e.rewired.length > 0)) expect(e.style).toBe(e.sourceStyle);

    const next = run(m, command);
    expect(validateModel(next)).toEqual([]);
    // The report is what the stored model derives after the edit.
    for (const c of plan.copies) {
      for (const e of c.wallEnds) {
        const solved = lineJoinsOf(next.elements, e.copyId)?.cleanups.find((x) => x.end === e.end);
        expect(solved?.style).toBe(e.style);
        expect([...(solved?.with ?? [])].sort()).toEqual([...e.rewired, ...e.met].sort());
      }
    }
    // The originals keep their own joins.
    expect(lineJoinsOf(next.elements, "w-1j-n")?.cleanups[1].with).toEqual(["w-1j-e"]);
  });

  it("reports a wall already on the target that a copied end now meets", () => {
    const m = floors();
    const command = copyCmd(SET, [{ levelId: "L2", token: "2j" }, { levelId: "L3", token: "3j" }]);
    const plan = allowAll(() => planCopyToLevels(m, command));
    expect(endOf(plan, 0, "w-2j-n", "start")).toMatchObject({ sourceStyle: "free", rewired: [], lost: [], met: ["w-2j-core"] });
    expect(endOf(plan, 1, "w-3j-n", "start")).toBeUndefined();
    const r = allowAll(() => executeCommand(m, command));
    if (!r.ok) throw new Error(r.error.message);
    expect(r.summary).toEqual(expect.arrayContaining([
      "Rewired 4 wall joins to the copies",
      "w-2j-n's start on Level 2 now meets w-2j-core, already there",
    ]));
  });

  it("lists a joined wall that isn't copied as left behind, and the end it no longer meets as lost", () => {
    const m = floors();
    const plan = allowAll(() => planCopyToLevels(m, copyCmd(["w-1j-n", "w-1j-e"])));
    expect(endOf(plan, 0, "w-2j-e", "end")).toMatchObject({ sourceStyle: expect.not.stringMatching(/^free$/), style: "free", rewired: [], lost: ["w-1j-s"], met: [] });
    expect(endOf(plan, 0, "w-2j-e", "start")).toMatchObject({ rewired: ["w-2j-n"] });
    expect(plan.leftBehind).toEqual([expect.objectContaining({ id: "w-1j-s", kind: "joined_wall", sourceId: "w-1j-e" })]);
    // The tee into the south wall's face is left behind when the south wall is copied without it.
    const full = allowAll(() => planCopyToLevels(m, copyCmd(SET)));
    expect(full.leftBehind).toEqual([expect.objectContaining({ id: "w-1j-t", kind: "joined_wall", sourceId: "w-1j-s", reason: expect.stringMatching(/w-1j-s's face/) })]);
  });

  it("copies a tee inside the set and keeps an end's disallowed join off", () => {
    let m = floors();
    m = run(m, { type: "set_element_values", elementIds: ["w-1j-n"], values: { "join.disallow_end": true } } as Command);
    const plan = allowAll(() => planCopyToLevels(m, copyCmd([...SET, "w-1j-t"])));
    expect(plan.leftBehind).toEqual([]);
    expect(endOf(plan, 0, "w-2j-t", "start")).toMatchObject({ style: "tee", sourceStyle: "tee", rewired: ["w-2j-s"] });
    // The north wall's end stays unjoined on the copy, as it is at the source.
    expect(endOf(plan, 0, "w-2j-n", "end")).toBeUndefined();
    expect((plan.records.find((r) => r.id === "w-2j-n") as Wall).values?.["join.disallow_end"]).toBe(true);
  });

  it("restores the existing target joins on undo and replays the same corners on redo", () => {
    const initial = floors();
    const history: Changeset[] = [];
    const step = (model: ModelState, command: Command, key: string) => {
      const result = allowAll(() => planCommit(model, [], {
        actor: { id: "fixture", name: "Fixture", kind: "human" as const },
        idempotencyKey: key, clientSessionId: "tab", baseRevision: model.revision, command,
      }, () => "2026-12-17T00:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      expect(canonicalJson(applyChangeset(model, result.changeset))).toBe(canonicalJson(result.model));
      history.push(result.changeset);
      return result;
    };
    const copied = step(initial, copyCmd(SET), "copy-2325");
    const undone = step(copied.model, { type: "undo", revision: copied.changeset.revision }, "undo-2325");
    expect(undone.model.elements["w-2j-n"]).toBeUndefined();
    expect(lineJoinsOf(undone.model.elements, "w-2j-core")?.cleanups).toEqual(lineJoinsOf(initial.elements, "w-2j-core")?.cleanups);
    const redone = step(undone.model, { type: "undo", revision: undone.changeset.revision }, "redo-2325");
    expect(validateModel(redone.model)).toEqual([]);
    for (const id of ["w-2j-n", "w-2j-e", "w-2j-s", "w-2j-core"]) {
      expect(lineJoinsOf(redone.model.elements, id)?.cleanups).toEqual(lineJoinsOf(copied.model.elements, id)?.cleanups);
    }
  });

  it("leaves a copy of parts alone: no wall ends without walls", () => {
    const m = floors();
    const plan = allowAll(() => planCopyToLevels(m, copyCmd(["w-1j-t"])));
    expect(plan.copies[0]?.wallEnds).toEqual([
      expect.objectContaining({ copyId: "w-2j-t", end: "start", sourceStyle: "tee", style: "free", lost: ["w-1j-s"], rewired: [], met: [] }),
    ]);
  });
});

it("reuses the warmed records and join lines for a second copy preview", () => {
  const model = run(floors(), wall("far", "L3", 0, 0, 2000, 0));
  const far = model.elements.far;
  if (far?.kind !== "wall") throw Error("missing unrelated wall");
  let scans = 0, geometryReads = 0;
  const elements = new Proxy({ ...model.elements, far: new Proxy(far, {
    get(target, key, receiver) {
      if (key === "start") geometryReads++;
      return Reflect.get(target, key, receiver);
    },
  }) }, {
    ownKeys(target) { scans++; return Reflect.ownKeys(target); },
  });
  const preview = () => allowAll(() => planCopyToLevels({ ...model, elements }, copyCmd(SET)));
  const first = preview();
  scans = geometryReads = 0;
  const second = preview();
  expect({ scans, geometryReads }).toEqual({ scans: 0, geometryReads: 0 });
  expect(second.copies).toEqual(first.copies);
  expect(endOf(second, 0, "w-2j-n", "start")?.met).toEqual(["w-2j-core"]);
});

function compositeIds(): ModelState {
  let m = floors();
  for (const step of [
    wall("zone", "L1", 10000, 0, 12000, 0),
    wall("wing|wall", "L1", 12000, 0, 12000, 2000),
    wall("zone|wing", "L1", 15000, 0, 17000, 0),
    wall("wall", "L1", 17000, 0, 17000, 2000),
  ]) m = run(m, step);
  return m;
}

it("lists both walls left behind when ids contain a separator", () => {
  const m = compositeIds();
  const partial = copyCmd(["wing|wall", "wall"], [{ levelId: "L3", idMap: { "wing|wall": "B|C", wall: "C" } }]);
  expect(allowAll(() => planCopyToLevels(m, partial)).leftBehind).toEqual([
    expect.objectContaining({ id: "zone", sourceId: "wing|wall", kind: "joined_wall" }),
    expect.objectContaining({ id: "zone|wing", sourceId: "wall", kind: "joined_wall" }),
  ]);
});

it("counts both rejoined corners when target ids contain a separator", () => {
  const m = compositeIds();
  const idMap = { zone: "A", "wing|wall": "B|C", "zone|wing": "A|B", wall: "C" };
  const full = copyCmd(Object.keys(idMap), [{ levelId: "L3", idMap }]);
  const result = allowAll(() => executeCommand(m, full));
  if (!result.ok) throw new Error(result.error.message);
  expect(result.summary).toContain("Rewired 2 wall joins to the copies");
  expect(lineJoinsOf(result.model.elements, "A")?.cleanups[1].with).toEqual(["B|C"]);
  expect(lineJoinsOf(result.model.elements, "A|B")?.cleanups[1].with).toEqual(["C"]);
});
