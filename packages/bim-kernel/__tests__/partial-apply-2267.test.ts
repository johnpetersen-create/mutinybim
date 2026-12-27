/**
 * @jest-environment node
 *
 * #2267: keep some of a proposal's changes. The kept changes land on their
 * own through the kernel's validation; a kept change that stands on a
 * dropped one (a door in a new wall) is refused, naming both.
 */
import { executeCommand, isPartialApplySelection, partialApplyPlan as plainPlan, withUpgradePolicy, type ModelState } from "../src";
import { twoLevels } from "./a13a-fixtures";

type RawCommand = { readonly type: string } & Readonly<Record<string, unknown>>;

const partialApplyPlan = (input: Parameters<typeof plainPlan>[0]) => withUpgradePolicy(() => true, () => plainPlan(input));

function apply(start: ModelState, commands: readonly RawCommand[]): ModelState {
  return withUpgradePolicy(() => true, () => applyAll(start, commands));
}

function applyAll(start: ModelState, commands: readonly RawCommand[]): ModelState {
  let state = start;
  for (const command of commands) {
    const res = executeCommand(state, command as Parameters<typeof executeCommand>[1]);
    if (!res.ok) throw new Error(`${command.type} refused: ${res.error.message}`);
    state = res.model;
  }
  return state;
}

const wall = (id: string, y: number): RawCommand => ({
  type: "create_element", elementId: id, kind: "wall", levelId: "L1",
  size: { thicknessMm: 200, heightMm: 3000 },
  placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } },
});

describe("partialApplyPlan (#2267)", () => {
  const start = twoLevels().head;
  const proposal = [
    wall("w-north", 0),
    { type: "create_hosted", elementId: "d-north", kind: "opening", openingType: "door", mark: "101", hostId: "w-north", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } },
    wall("w-south", 5000),
    wall("w-east", 10000),
  ];
  const after = apply(start, proposal);

  it("validates the entire selection before either preview or apply", () => {
    expect(isPartialApplySelection(["d-104", "win-101"])).toBe(true);
    for (const invalid of [null, "", " ", 0, {}]) {
      expect(isPartialApplySelection(["d-104", invalid])).toBe(false);
    }
    expect(isPartialApplySelection("d-104")).toBe(false);
  });

  it("lands independent kept changes alone and leaves the dropped ones out", () => {
    const plan = partialApplyPlan({ before: start, after, keep: ["w-south", "w-east"] });
    expect(plan.ok).toBe(true);
    expect(plan.same).toBe(false);
    expect(plan.kept).toEqual(expect.arrayContaining(["w-south", "w-east"]));
    expect(plan.dropped).toEqual(expect.arrayContaining(["w-north", "d-north"]));
    expect(plan.missingDependencies).toEqual([]);
    expect(plan.result?.elements["w-south"]).toBeDefined();
    expect(plan.result?.elements["w-east"]).toBeDefined();
    expect(plan.result?.elements["w-north"]).toBeUndefined();
    expect(plan.result?.elements["d-north"]).toBeUndefined();
  });

  it("refuses a kept door whose new wall is dropped, naming both", () => {
    const plan = partialApplyPlan({ before: start, after, keep: ["d-north", "w-south"] });
    expect(plan.ok).toBe(false);
    expect(plan.missingDependencies).toContainEqual({ kept: "d-north", needs: "w-north" });
    expect(plan.problem).toContain('"d-north" needs "w-north"');
    expect(plan.landing).toBeUndefined();

    const both = partialApplyPlan({ before: start, after, keep: ["d-north", "w-north"] });
    expect(both.ok).toBe(true);
    expect(both.result?.elements["d-north"]).toBeDefined();
  });

  it("refuses a kept wall move that would also move a dropped door", () => {
    const before = apply(start, proposal.slice(0, 2));
    const moved = apply(before, [
      { type: "move_wall", wallId: "w-north", delta: { x: 0, y: 1000 } },
      wall("w-south", 5000),
    ]);
    expect(before.elements["d-north"]).toMatchObject({ position: { y: 0 } });
    expect(moved.elements["d-north"]).toMatchObject({ position: { y: 1000 } });

    const plan = partialApplyPlan({ before, after: moved, keep: ["w-north"] });
    expect(plan.ok).toBe(false);
    expect(plan.dropped).toContain("d-north");
    expect(plan.problem).toContain("d-north");
    expect(plan.landing).toBeUndefined();
    expect(plan.result).toBeUndefined();

    const both = partialApplyPlan({ before, after: moved, keep: ["w-north", "d-north"] });
    expect(both.ok).toBe(true);
    expect(both.result?.elements["d-north"]).toMatchObject({ position: { y: 1000 } });
    expect(both.result?.elements["w-south"]).toBeUndefined();

    const independent = partialApplyPlan({ before, after: moved, keep: ["w-south"] });
    expect(independent.ok).toBe(true);
    expect(independent.result?.elements["d-north"]).toEqual(before.elements["d-north"]);
  });

  it("keeping every change is the same as approving the whole proposal", () => {
    const plan = partialApplyPlan({ before: start, after, keep: ["w-north", "d-north", "w-south", "w-east"] });
    expect(plan.ok).toBe(true);
    expect(plan.same).toBe(true);
    expect(plan.dropped).toEqual([]);
    for (const id of ["w-north", "d-north", "w-south", "w-east"]) expect(plan.result?.elements[id]).toBeDefined();
  });

  it("refuses an empty keep and ids that are not changes of the proposal", () => {
    expect(partialApplyPlan({ before: start, after, keep: [] })).toMatchObject({ ok: false, problem: expect.stringContaining("Keep at least one change") });
    expect(partialApplyPlan({ before: start, after, keep: ["w-south", "nope"] })).toMatchObject({ ok: false, unknown: ["nope"] });
  });

  it("a kept removal needs the dropped change that moved something off it", () => {
    const withDoor = apply(start, proposal.slice(0, 2));
    const removal = apply(withDoor, [
      { type: "delete_elements", ids: ["d-north"] },
      { type: "delete_elements", ids: ["w-north"] },
    ]);
    const plan = partialApplyPlan({ before: withDoor, after: removal, keep: ["w-north"] });
    expect(plan.ok).toBe(false);
    expect(plan.missingDependencies).toContainEqual({ kept: "w-north", needs: "d-north" });
  });
});
