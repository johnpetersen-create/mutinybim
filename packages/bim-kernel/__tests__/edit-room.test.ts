/**
 * @jest-environment node
 *
 * Tests for `edit_room` (issue #4526): changing a room's number, name, or both
 * in place while preserving its id, outline, tags, hosted references, and
 * history; atomic multi-room renumbering/swaps in one step with one undo;
 * schedule cell edits; locks; no-op and wrong-kind refusals; and concurrent
 * field-level conflict detection.
 */
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  buildViewScene,
  executeCommand,
  fieldProviderRegistry,
  parseCommand,
  planCommit,
  roomOf,
  sceneToSvg,
  tagLines,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type ModelState,
  type Room,
} from "../src";
import { planFieldEdit } from "../src/schedules/engine/edit";
import { withPackSet } from "../src/packs/scope";
import { resolvePackPins } from "../src/packs/set";
import { ARCHITECTURE_PACK } from "../../bim-pack-architecture/src/pack";

const ARCH_PACKS = resolvePackPins([ARCHITECTURE_PACK], undefined).set;

const rect = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

function baseModel(): { model: ModelState; history: Changeset[] } {
  let model: ModelState = {
    modelId: "room-edit-test",
    revision: asRevision(0),
    elements: {
      L1: {
        id: asElementId("L1"),
        kind: "level",
        version: 0,
        authoredRev: {},
        partition: { level: "*", zone: "*", discipline: "*" },
        name: "Level 1",
        elevationMm: 0,
      },
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const history: Changeset[] = [];
  const actor = { id: "u1", name: "Architect", kind: "human" as const };
  const apply = (command: Command, id: string) => {
    const decision = withUpgradePolicy(() => true, () =>
      planCommit(model, [], { idempotencyKey: id, baseRevision: model.revision, actor, command }, () => "2026-12-30T00:00:00Z", history),
    );
    if (!decision.ok) throw new Error(`Setup failed for ${id}: ${decision.error.message}`);
    model = decision.model;
    history.push(decision.changeset);
  };
  apply(
    {
      type: "add_architecture",
      levelId: "L1",
      walls: [{ wallId: "w-1", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 }, thicknessMm: 150 }],
      openings: [],
      casework: [],
      rooms: [
        { roomId: "rm-101", number: "101", name: "Office", outline: rect(0, 0, 5000, 4000), heightMm: 2743 },
        { roomId: "rm-102", number: "102", name: "Conference", outline: rect(5000, 0, 5000, 4000), heightMm: 2743 },
      ],
    },
    "setup-arch",
  );
  apply(
    { type: "create_view", viewId: "v-l1", viewType: "floor_plan", name: "Level 1 Plan", props: { level: "Level 1", scale: 96 } },
    "setup-view",
  );
  apply(
    {
      type: "add_drawing_item",
      itemId: "tag-rm-101",
      ownerId: "v-l1",
      shape: "tag",
      points: [{ x: 2500, y: 2000 }],
      tag: { elementId: "rm-101", template: "name_number", leader: false },
    },
    "setup-tag",
  );
  apply(
    {
      type: "create_space",
      spaces: [{ spaceId: "sp-101", levelId: "L1", number: "S101", name: "Space One", outline: rect(0, 5000, 3000, 3000) }],
    },
    "setup-space",
  );
  return { model, history };
}

function commit(
  state: { model: ModelState; history: Changeset[] },
  command: Command,
  actor = { id: "u1", name: "Architect", kind: "human" as const },
  sinceBase: readonly Changeset[] = [],
) {
  const decision = withUpgradePolicy(() => true, () =>
    planCommit(
      state.model,
      sinceBase,
      { idempotencyKey: `cmd-${state.history.length + 1}`, baseRevision: state.model.revision, actor, command },
      () => "2026-12-30T00:01:00Z",
      state.history,
    ),
  );
  if (decision.ok) {
    state.model = decision.model;
    state.history.push(decision.changeset);
  }
  return decision;
}

describe("edit_room command (#4526)", () => {
  it("renumbers and renames a room in place, preserving id, geometry, tags, and live readers", () => {
    const state = baseModel();
    const before = state.model.elements["rm-101"] as Room;
    expect(before.kind).toBe("room");

    const res = commit(state, { type: "edit_room", roomId: "rm-101", number: "102A", name: "Meeting room" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const after = state.model.elements["rm-101"] as Room;
    expect(after.id).toBe(before.id);
    expect(after.number).toBe("102A");
    expect(after.name).toBe("Meeting room");
    expect(after.outline).toEqual(before.outline);
    expect(after.areaSqM).toBe(before.areaSqM);
    expect(after.heightMm).toBe(before.heightMm);
    expect(after.partition).toEqual(before.partition);
    expect(state.model.elements["tag-rm-101"]).toBeDefined();

    // Room tag and plan rendering immediately reflect the new number and name.
    const tagItem = state.model.elements["tag-rm-101"];
    expect(tagItem?.kind).toBe("drawing_item");
    if (tagItem?.kind === "drawing_item" && tagItem.tag) {
      expect(tagLines(state.model, tagItem.tag)).toEqual(["Meeting room", "102A"]);
    }
    const svg = sceneToSvg(buildViewScene(state.model, "v-l1").scene);
    expect(svg).toContain("102A");
    expect(svg).toContain("MEETING ROOM");

    // Elements standing inside the room read the updated room number and name.
    const probePart = {
      id: asElementId("p-in-room"),
      kind: "part" as const,
      version: 0,
      authoredRev: {},
      typeId: asElementId("t-1"),
      levelId: asElementId("L1"),
      position: { x: 2500, y: 2000 },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "R1",
      values: {},
    };
    const foundRoom = roomOf(state.model.elements, probePart);
    expect(foundRoom?.id).toBe("rm-101");
    expect(foundRoom?.number).toBe("102A");
    expect(foundRoom?.name).toBe("Meeting room");

    // Architecture room fields read the updated values directly.
    withPackSet(ARCH_PACKS, () => {
      const reg = fieldProviderRegistry();
      expect(reg.field("arch.room", "number")?.read?.(after, { elements: state.model.elements })).toBe("102A");
      expect(reg.field("arch.room", "name")?.read?.(after, { elements: state.model.elements })).toBe("Meeting room");
    });

    // One undo restores both the old number and the old name.
    const targetRev = res.changeset.revision;
    const undone = commit(state, { type: "undo", revision: targetRev });
    expect(undone.ok).toBe(true);
    const restored = state.model.elements["rm-101"] as Room;
    expect(restored.id).toBe("rm-101");
    expect(restored.number).toBe("101");
    expect(restored.name).toBe("Office");
    expect(restored.outline).toEqual(before.outline);
  });

  it("updates number only, name only, trims input, and allows clearing number to empty string", () => {
    const state = baseModel();

    const r1 = commit(state, { type: "edit_room", roomId: "rm-101", number: "  105  " });
    expect(r1.ok).toBe(true);
    expect((state.model.elements["rm-101"] as Room).number).toBe("105");
    expect((state.model.elements["rm-101"] as Room).name).toBe("Office");

    const r2 = commit(state, { type: "edit_room", roomId: "rm-101", name: "  Studio  " });
    expect(r2.ok).toBe(true);
    expect((state.model.elements["rm-101"] as Room).number).toBe("105");
    expect((state.model.elements["rm-101"] as Room).name).toBe("Studio");

    const r3 = commit(state, { type: "edit_room", roomId: "rm-101", number: "" });
    expect(r3.ok).toBe(true);
    expect((state.model.elements["rm-101"] as Room).number).toBe("");
    expect((state.model.elements["rm-101"] as Room).name).toBe("Studio");
  });

  it("refuses no-op changes, missing ids, non-room ids, and blank names, naming the failing id", () => {
    const { model } = baseModel();

    // Missing neither number nor name
    const empty = executeCommand(model, { type: "edit_room", roomId: "rm-101" });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error.code).toBe("invalid_value");
      expect(empty.error.message).toContain("rm-101");
      expect(empty.error.elementIds).toEqual(["rm-101"]);
    }

    // Same number and name (no-op)
    const noop = executeCommand(model, { type: "edit_room", roomId: "rm-101", number: "101", name: "Office" });
    expect(noop.ok).toBe(false);
    if (!noop.ok) {
      expect(noop.error.code).toBe("invalid_value");
      expect(noop.error.message).toContain("rm-101");
      expect(noop.error.elementIds).toEqual(["rm-101"]);
    }

    // Missing id
    const missing = executeCommand(model, { type: "edit_room", roomId: "rm-ghost", number: "999" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("element_not_found");
      expect(missing.error.message).toContain("rm-ghost");
      expect(missing.error.elementIds).toEqual(["rm-ghost"]);
    }

    // Non-room ids (wall, space, level)
    for (const badId of ["w-1", "sp-101", "L1"]) {
      const wrong = executeCommand(model, { type: "edit_room", roomId: badId, name: "Lobby" });
      expect(wrong.ok).toBe(false);
      if (!wrong.ok) {
        expect(wrong.error.code).toBe("wrong_kind");
        expect(wrong.error.message).toContain(badId);
        expect(wrong.error.elementIds).toEqual([badId]);
      }
    }

    // Blank/whitespace-only name rejected by both schema and direct execution
    expect(parseCommand({ type: "edit_room", roomId: "rm-101", name: "   " }).success).toBe(false);
    const blankDirect = executeCommand(model, { type: "edit_room", roomId: "rm-101", name: "   " });
    expect(blankDirect.ok).toBe(false);
    if (!blankDirect.ok) {
      expect(blankDirect.error.code).toBe("invalid_value");
      expect(blankDirect.error.message).toContain("rm-101");
    }
    const trimNoop = executeCommand(model, { type: "edit_room", roomId: "rm-101", number: "  101  " });
    expect(trimNoop.ok).toBe(false);
  });

  it("allows duplicate room numbers on one level and supports atomic multi-room swaps with one undo", () => {
    const state = baseModel();

    // Direct duplicate room number is allowed (left to checks).
    const dup = executeCommand(state.model, { type: "edit_room", roomId: "rm-101", number: "102" });
    expect(dup.ok).toBe(true);

    // Atomic swap of 101 <-> 102 in one batch_edits step
    const swap = commit(state, {
      type: "batch_edits",
      label: "Swap rooms 101 and 102",
      commands: [
        { type: "edit_room", roomId: "rm-101", number: "102", name: "Meeting room" },
        { type: "edit_room", roomId: "rm-102", number: "101", name: "Office" },
      ],
    });
    expect(swap.ok).toBe(true);
    if (!swap.ok) return;

    expect((state.model.elements["rm-101"] as Room)).toMatchObject({ id: "rm-101", number: "102", name: "Meeting room" });
    expect((state.model.elements["rm-102"] as Room)).toMatchObject({ id: "rm-102", number: "101", name: "Office" });

    // One undo restores both rooms cleanly
    const undone = commit(state, { type: "undo", revision: swap.changeset.revision });
    expect(undone.ok).toBe(true);
    expect((state.model.elements["rm-101"] as Room)).toMatchObject({ id: "rm-101", number: "101", name: "Office" });
    expect((state.model.elements["rm-102"] as Room)).toMatchObject({ id: "rm-102", number: "102", name: "Conference" });

    // Atomic rollback when a second room in a batch fails
    const partial = executeCommand(state.model, {
      type: "batch_edits",
      label: "Broken renumber",
      commands: [
        { type: "edit_room", roomId: "rm-101", number: "103" },
        { type: "edit_room", roomId: "w-1", number: "104" },
      ],
    });
    expect(partial.ok).toBe(false);
    if (!partial.ok) {
      expect(partial.error.message).toContain("w-1");
    }
    expect((state.model.elements["rm-101"] as Room).number).toBe("101");
  });

  it("refuses editing a locked room", () => {
    const state = baseModel();
    const lockRes = commit(state, { type: "set_element_locks", ids: ["rm-101"], locked: true });
    expect(lockRes.ok).toBe(true);

    const refused = executeCommand(state.model, { type: "edit_room", roomId: "rm-101", number: "109" });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe("locked");
      expect(refused.error.elementIds).toContain("rm-101");
    }
  });

  it("detects concurrent competing edits on the same field without false conflicts across number vs name", () => {
    const state = baseModel();
    const baseRev = state.model.revision;
    const alice = { id: "alice", name: "Alice", kind: "human" as const };
    const bob = { id: "bob", name: "Bob", kind: "human" as const };

    const aliceEdit = commit(state, { type: "edit_room", roomId: "rm-101", number: "105" }, alice);
    expect(aliceEdit.ok).toBe(true);
    if (!aliceEdit.ok) return;

    // Bob edits name based on baseRev: non-overlapping field -> allowed!
    const bobName = planCommit(
      state.model,
      [aliceEdit.changeset],
      { idempotencyKey: "bob-name", baseRevision: baseRev, actor: bob, command: { type: "edit_room", roomId: "rm-101", name: "Focus Room" } },
      () => "2026-12-30T00:02:00Z",
      state.history,
    );
    expect(bobName.ok).toBe(true);

    // Bob edits number to a different value based on baseRev -> conflict!
    const bobNumber = planCommit(
      state.model,
      [aliceEdit.changeset],
      { idempotencyKey: "bob-num", baseRevision: baseRev, actor: bob, command: { type: "edit_room", roomId: "rm-101", number: "106" } },
      () => "2026-12-30T00:02:00Z",
      state.history,
    );
    expect(bobNumber.ok).toBe(false);
    if (!bobNumber.ok) {
      expect(bobNumber.error.code).toBe("conflict");
      expect(bobNumber.conflict?.reason).toBe("competing_authored_value");
    }
  });

  it("supports room schedule cell edits via edit_room field writers", () => {
    const { model } = baseModel();
    const room = model.elements["rm-101"] as Room;
    withPackSet(ARCH_PACKS, () => {
      const reg = fieldProviderRegistry();
      const numField = reg.field("arch.room", "number");
      const nameField = reg.field("arch.room", "name");
      expect(numField?.writer).toEqual({ kind: "command", command: "edit_room", argument: "number" });
      expect(nameField?.writer).toEqual({ kind: "command", command: "edit_room", argument: "name" });

      const planNum = planFieldEdit(
        model.elements,
        [room],
        { label: "Room number", valueType: "text", writer: { scope: "instance" }, target: { kind: "command", command: "edit_room", argument: "number" } },
        "205",
      );
      expect(planNum.ok).toBe(true);
      if (planNum.ok) {
        expect(planNum.commands).toEqual([{ type: "edit_room", roomId: "rm-101", number: "205" }]);
      }

      const planName = planFieldEdit(
        model.elements,
        [room],
        { label: "Room name", valueType: "text", writer: { scope: "instance" }, target: { kind: "command", command: "edit_room", argument: "name" } },
        "Boardroom",
      );
      expect(planName.ok).toBe(true);
      if (planName.ok) {
        expect(planName.commands).toEqual([{ type: "edit_room", roomId: "rm-101", name: "Boardroom" }]);
      }
    });
  });
});
