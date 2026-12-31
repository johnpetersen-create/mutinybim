import { checkInterveningEditors, compareElementsToBase, compareToBaseSelectionProblem, type BimElement } from "../src";

const el = (record: Record<string, unknown>) => ({ version: 1, authoredRev: {}, ...record }) as unknown as BimElement;
const wall = el({ id: "w1", kind: "wall", systemClass: "architecture", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, typeId: "t1", levelId: "L1", values: { fire: 1 } });

describe("compareElementsToBase (#2353)", () => {
  it("groups changed fields, keeps every chosen id and never copies values", () => {
    const moved = { ...wall, end: { x: 5300, y: 0 }, typeId: "t2", version: 2, values: { fire: 2 }, futureField: "x" } as unknown as BimElement;
    const result = compareElementsToBase(
      { w1: wall, w2: wall && { ...wall, id: "w2" } as BimElement, gone: { ...wall, id: "gone" } as BimElement, ghost: null, fresh: null, k: { ...wall, id: "k" } as BimElement },
      { w1: moved, w2: { ...wall, id: "w2", version: 9 } as BimElement, gone: null, fresh: { ...wall, id: "fresh" } as BimElement, ghost: null, k: { ...wall, id: "k", kind: "slab" } as BimElement },
      ["w1", "w2", "gone", "fresh", "ghost", "k", "unread"],
      [{ id: "route", label: "Route", elementIds: ["w1", "w2"] }, { id: "quiet", label: "Quiet", elementIds: ["w2"] }, { id: "open", label: "Open", elementIds: ["w2", "unread"] }],
    );
    expect(result).toEqual({
      added: ["fresh"], removed: ["gone"],
      changed: [{ id: "w1", kind: "wall", categories: ["geometry", "type", "parameters", "other"] }],
      unchanged: ["w2"],
      unresolved: [{ id: "ghost", reason: "absent_both" }, { id: "k", reason: "kind_changed" }, { id: "unread", reason: "unread" }],
      interfaces: [
        { id: "route", label: "Route", state: "changed", changedIds: ["w1"], unresolvedIds: [] },
        { id: "quiet", label: "Quiet", state: "unchanged", changedIds: [], unresolvedIds: [] },
        { id: "open", label: "Open", state: "unresolved", changedIds: [], unresolvedIds: ["unread"] },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/5300|t2|"x"/);
  });

  it("uses the same live records as model diff and keeps unread interfaces unresolved", () => {
    const live = el({ id: "note", kind: "text_note" });
    const deleted = el({ ...live, deleted: true });
    const compare = (a: BimElement | null | undefined, b: BimElement | null | undefined) =>
      compareElementsToBase({ note: a }, { note: b }, ["note"], [{ id: "g", label: "Notes", elementIds: ["note"] }]);
    const changed = [{ state: "changed", changedIds: ["note"] }];
    expect(compare(live, deleted)).toMatchObject({ removed: ["note"], changed: [], interfaces: changed });
    expect(compare(deleted, live)).toMatchObject({ added: ["note"], changed: [], interfaces: changed });
    expect(compare(live, el({ ...live, deleted: false }))).toMatchObject({ unchanged: ["note"] });
    for (const other of [null, deleted]) {
      expect(compare(deleted, other)).toMatchObject({ unresolved: [{ reason: "absent_both" }], interfaces: [{ state: "unresolved", unresolvedIds: ["note"] }] });
    }
    for (const other of [undefined, el({ ...deleted, id: "different" })]) {
      expect(compare(other, deleted)).toMatchObject({ unresolved: [{ reason: "unread" }] });
    }
  });

  it("leaves private notes out of the comparison", () => {
    const note = (privateNote: string) => el({ id: "d1", kind: "determination", determination: { status: "open", subject: "Door", privateNote } });
    expect(compareElementsToBase({ d1: note("first") }, { d1: note("second, secret") }, ["d1"])).toMatchObject({ changed: [], unchanged: ["d1"] });
  });

  it("refuses a wrong selection in words", () => {
    expect(compareToBaseSelectionProblem(["a"], [])).toBeNull();
    expect(compareToBaseSelectionProblem([])).toMatch(/one to 500/);
    expect(compareToBaseSelectionProblem(["a", "a"])).toMatch(/twice/);
    expect(compareToBaseSelectionProblem(["a"], [{ id: "g", label: "G", elementIds: ["b"] }])).toMatch(/not among the elements chosen/);
    expect(compareToBaseSelectionProblem(["a"], [{ id: "g", label: "G", elementIds: [] }])).toMatch(/lists no elements/);
    expect(compareToBaseSelectionProblem(["a"], [{ id: "g", label: "G", elementIds: ["a"] }, { id: "g", label: "H", elementIds: ["a"] }])).toMatch(/named twice/);
    expect(compareToBaseSelectionProblem(["a"], [{ id: "bad id", label: "G", elementIds: ["a"] }])).toMatch(/has an id/);
  });
});

describe("checkInterveningEditors (#2353)", () => {
  it("passes when every revision in (afterRevision, throughRevision] is authored by expectedActorId", () => {
    const commits = [
      { revision: 2, actorId: "user-other" }, // outside interval (at lower boundary)
      { revision: 3, actorId: "user-alice" },
      { revision: 4, actorId: "user-alice" },
      { revision: 5, actorId: "user-other" }, // outside interval (above upper boundary)
    ];
    expect(checkInterveningEditors(commits, { afterRevision: 2, throughRevision: 4, expectedActorId: "user-alice", boundaryActorId: "user-alice" })).toEqual({
      status: "clean",
      checkedRevisions: 2,
      interveningRevisions: [],
      interveningActorCount: 0,
    });
  });

  it("passes with zero checked revisions when afterRevision equals throughRevision and boundary actor matches", () => {
    expect(checkInterveningEditors([], { afterRevision: 5, throughRevision: 5, expectedActorId: "user-alice", boundaryActorId: "user-alice" })).toEqual({
      status: "clean",
      checkedRevisions: 0,
      interveningRevisions: [],
      interveningActorCount: 0,
    });
  });

  it("refuses when another editor committed inside the interval", () => {
    const commits = [
      { revision: 3, actorId: "user-alice" },
      { revision: 4, actorId: "user-bob" },
      { revision: 5, actorId: "user-carol" },
      { revision: 6, actorId: "user-alice" },
    ];
    const result = checkInterveningEditors(commits, { afterRevision: 2, throughRevision: 6, expectedActorId: "user-alice" });
    expect(result).toMatchObject({
      status: "refused",
      reason: "intervening_edits",
      checkedRevisions: 4,
      interveningRevisions: [4, 5],
      interveningActorCount: 2,
    });
    expect(result.status === "refused" && result.message).toMatch(/r4, r5/);
  });

  it("fails closed on missing revisions (truncated history), mismatched boundary actor, blank actor, or invalid range", () => {
    expect(checkInterveningEditors([{ revision: 3, actorId: "user-alice" }], { afterRevision: 2, throughRevision: 5, expectedActorId: "user-alice" })).toMatchObject({
      status: "refused",
      reason: "history_incomplete",
      checkedRevisions: 1,
      missingRevisionCount: 2,
    });
    expect(checkInterveningEditors([], { afterRevision: 2, throughRevision: 2, expectedActorId: "user-alice", boundaryActorId: "user-bob" })).toMatchObject({
      status: "refused",
      reason: "boundary_actor_mismatch",
      interveningActorCount: 1,
    });
    expect(checkInterveningEditors([], { afterRevision: 2, throughRevision: 3, expectedActorId: " " })).toMatchObject({
      status: "refused",
      reason: "missing_actor",
    });
    expect(checkInterveningEditors([], { afterRevision: 5, throughRevision: 3, expectedActorId: "user-alice" })).toMatchObject({
      status: "refused",
      reason: "invalid_range",
    });
  });

  it("treats server-bound agent:<owner>:<run> as the same owner while refusing another owner's agent or unbound agent ids", () => {
    expect(checkInterveningEditors(
      [{ revision: 3, actorId: "agent:user-alice:run-42" }, { revision: 4, actorId: "user-alice" }],
      { afterRevision: 2, throughRevision: 4, expectedActorId: "user-alice", boundaryActorId: "user-alice" },
    )).toMatchObject({ status: "clean", checkedRevisions: 2 });

    expect(checkInterveningEditors(
      [{ revision: 3, actorId: "agent:user-bob:run-99" }],
      { afterRevision: 2, throughRevision: 3, expectedActorId: "user-alice" },
    )).toMatchObject({ status: "refused", reason: "intervening_edits", interveningRevisions: [3], interveningActorCount: 1 });

    expect(checkInterveningEditors(
      [{ revision: 3, actorId: "agent:local" }],
      { afterRevision: 2, throughRevision: 3, expectedActorId: "user-alice" },
    )).toMatchObject({ status: "refused", reason: "intervening_edits", interveningRevisions: [3], interveningActorCount: 1 });
  });
});
