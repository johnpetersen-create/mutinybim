/** @jest-environment node */
import { commandSchema, planCommit, withUpgradePolicy, WALLS_END_ATTACHMENT_FEATURE } from "../src";
import { readCoreElement } from "../src/elements/read";
import { Log, element, twoLevels } from "./a13a-fixtures";

function walls() {
  const m = twoLevels();
  for (const [index, id] of ["partition", "first", "second"].entries()) {
    m.ok({ type: "create_element", kind: "wall", elementId: id, levelId: "L1",
      placement: { kind: "line", start: { x: 0, y: index * 1000 }, end: { x: 4000, y: index * 1000 } } });
  }
  return m;
}

const bind = { type: "set_wall_end_attachment", wallId: "partition", end: "start", target: { wallId: "first", part: "face" } };

describe("set_wall_end_attachment", () => {
  it("writes one named end without moving geometry and restores it on undo", () => {
    const m = walls();
    const before = element(m.head, "partition");
    const receiver = element(m.head, "first");
    if (before.kind !== "wall") throw new Error("expected a wall");
    m.ok(bind);
    m.ok({ ...bind, end: "end", target: { wallId: "second", part: "start" } });
    m.ok({ ...bind, target: { wallId: "second", part: "end" } });
    const read = () => element(m.head, "partition");
    expect(read()).toMatchObject({ start: before.start, end: before.end, endAttachments: {
      start: { wallId: "second", part: "end" }, end: { wallId: "second", part: "start" },
    } });
    expect(element(m.head, "first")).toEqual(receiver);
    const saved = JSON.parse(JSON.stringify(read()));
    expect(readCoreElement(saved)).toEqual({ ok: true, element: saved });
    m.ok({ ...bind, target: null });
    expect(read()).toHaveProperty("endAttachments", { end: { wallId: "second", part: "start" } });
    const cleared = m.ok({ ...bind, end: "end", target: null });
    expect(read()).not.toHaveProperty("endAttachments");
    m.ok({ type: "undo", revision: cleared.revision });
    expect(read()).toHaveProperty("endAttachments", { end: { wallId: "second", part: "start" } });
  });

  it("conflicts on competing edits to one end but allows independent edits to opposite ends", () => {
    const m = walls();
    const baseRevision = m.head.revision;
    const edit = m.ok(bind);
    const applyFromBase = (end: "start" | "end") => withUpgradePolicy(() => true, () => planCommit(m.head, [edit], {
      actor: { id: "another-user", kind: "human", name: "Another user" }, baseRevision, idempotencyKey: "wall-end-concurrent",
      command: commandSchema.parse({ ...bind, end, target: { wallId: "second", part: "end" } }),
    }));
    expect(applyFromBase("start")).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(applyFromBase("end")).toMatchObject({ ok: true, model: { elements: { partition: { endAttachments: {
      start: bind.target, end: { wallId: "second", part: "end" },
    } } } } });
  });

  it("refuses an invalid target, wrong source, or peer that cannot store the binding", () => {
    const m = walls();
    for (const wallId of ["missing", "L1", "partition"]) {
      expect(m.submit({ ...bind, target: { wallId, part: "face" } }).ok).toBe(false);
    }
    expect(m.submit({ ...bind, wallId: "L1" }).ok).toBe(false);
    expect(m.submit({ ...bind, target: { wallId: "first", part: "middle" } }).ok).toBe(false);
    expect(m.refused(bind, (feature) => feature !== WALLS_END_ATTACHMENT_FEATURE)).toMatch(/support wall-end attachments/);
    const wall = element(m.head, "partition");
    expect(wall).not.toHaveProperty("endAttachments");
    expect(readCoreElement({ ...wall, endAttachments: { start: { wallId: 7, part: "face" } } }).ok).toBe(false);
  });

  it("preserves future attachment parts and fields on read and while editing the other end", () => {
    const source = walls();
    const wall = element(source.head, "partition");
    if (wall.kind !== "wall") throw new Error("expected a wall");
    const attachment = { wallId: element(source.head, "second").id, part: "future-edge", edgeIndex: 2 };
    const stored = { ...wall, endAttachments: { end: attachment } };
    expect(readCoreElement(stored)).toEqual({ ok: true, element: stored });
    const m = new Log({ ...source.head, elements: { ...source.head.elements, [wall.id]: stored } });
    m.ok(bind);
    expect(element(m.head, wall.id)).toHaveProperty("endAttachments.end", attachment);
    m.ok({ ...bind, end: "end", target: null });
    expect(element(m.head, wall.id)).toHaveProperty("endAttachments", { start: bind.target });
  });

  it("keeps the name after the target is deleted, so the owner can inspect or clear it", () => {
    const m = walls();
    m.ok(bind);
    m.ok({ type: "delete_elements", ids: ["first"], policy: "disconnect" });
    expect(element(m.head, "partition")).toHaveProperty("endAttachments.start", bind.target);
    m.ok({ ...bind, target: null });
    expect(element(m.head, "partition")).not.toHaveProperty("endAttachments");
  });
});
