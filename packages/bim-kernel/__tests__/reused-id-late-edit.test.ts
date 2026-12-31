/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// An edit sent before someone replaced an element under the same id doesn't land on the new one.
import { commandSchema, DEFAULT_SETTINGS, planCommit, withoutUpgrades, withUpgradePolicy, asRevision, type Changeset, type ModelState } from "../src";

type Raw = { readonly type: string; readonly [key: string]: unknown };
const wall = (id: string, y: number): Raw => ({ type: "create_element", elementId: id, kind: "wall", levelId: "L", placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } });
const remove: Raw = { type: "delete_elements", ids: ["w"], policy: "disconnect" };
const thicker: Raw = { type: "set_element_thickness", elementIds: ["w"], thicknessMm: 300 };

/** Ann's and Ben's saves on one model, each decided as the server does. */
function shared() {
  let head: ModelState = { modelId: "reused", settings: DEFAULT_SETTINGS, revision: asRevision(0), elements: {}, connections: [] };
  const log: Changeset[] = [];
  const send = (who: "Ann" | "Ben", raw: Raw, baseRevision: number = head.revision) => {
    const command = commandSchema.parse(raw);
    const decide = () => planCommit(head, log.filter((cs) => cs.revision > baseRevision), { command, actor: { id: who, name: who, kind: "human" }, clientSessionId: who, idempotencyKey: `reused-${who}-${log.length}`, baseRevision }, () => "2026-12-31T00:00:00Z", log);
    const decision = withUpgradePolicy(() => true, () => (command.type === "undo" ? withoutUpgrades(decide) : decide()));
    if (decision.ok) {
      head = decision.model;
      log.push(decision.changeset);
    }
    return decision;
  };
  const did = (who: "Ann" | "Ben", raw: Raw) => {
    const decision = send(who, raw);
    if (!decision.ok) throw new Error(decision.error.message);
    return head.revision;
  };
  did("Ann", { type: "create_level", levelId: "L", name: "Ground", elevationMm: 0 });
  const seen = did("Ann", wall("w", 0));
  return { send, did, seen, get head() { return head; } };
}

const late: readonly (readonly [string, Raw])[] = [
  ["a thickness", thicker],
  ["a move", { type: "move_elements", ids: ["w"], delta: { x: 0, y: 500 } }],
  ["a value", { type: "set_element_values", elementIds: ["w"], values: { "fire.rating": "1 HR" } }],
  ["a door in it", { type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } }],
  ["a batch that names it", { type: "batch_edits", commands: [wall("other", 4000), thicker] }],
];

describe("an edit sent before its element was replaced", () => {
  it.each(late)("%s conflicts, and leaves the new wall alone", (_what, edit) => {
    const m = shared();
    m.did("Ann", remove);
    const made = m.did("Ann", wall("w", 9000));
    const before = m.head;
    const decision = m.send("Ben", edit, m.seen);
    expect(decision).toMatchObject({ ok: false, error: { code: "conflict", elementIds: ["w"] }, conflict: { withActor: { name: "Ann" }, withRevision: made } });
    expect(decision.ok ? "" : decision.error.message).toBe("Ann replaced w with a new element after you looked at it; check the new one first");
    expect(m.head).toBe(before);
    // Ben has now seen the new wall, so the same edit is meant for it.
    expect(m.send("Ben", edit)).toMatchObject({ ok: true });
  });

  it("goes through when the element was only taken away and put back", () => {
    const m = shared();
    m.did("Ann", { type: "undo", revision: m.did("Ann", remove) });
    expect(m.send("Ben", thicker, m.seen)).toMatchObject({ ok: true });
    const again = shared();
    again.did("Ann", remove);
    again.did("Ann", wall("w", 0));
    expect(again.send("Ben", thicker, again.seen)).toMatchObject({ ok: true });
  });

  it("conflicts when the new one was undone and then brought back", () => {
    const m = shared();
    m.did("Ann", remove);
    const undone = m.did("Ann", { type: "undo", revision: m.did("Ann", wall("w", 9000)) });
    m.did("Ann", { type: "undo", revision: undone });
    expect(m.head.elements["w" as never]).toMatchObject({ start: { y: 9000 } });
    expect(m.send("Ben", thicker, m.seen)).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("does not treat a command name as a reference to an unrelated replacement", () => {
    const m = shared();
    const seen = m.did("Ann", wall("create_level", 4000));
    m.did("Ann", { ...remove, ids: ["create_level"] });
    m.did("Ann", wall("create_level", 9000));
    expect(m.send("Ben", { type: "create_level", levelId: "L2", name: "Second", elevationMm: 4000 }, seen)).toMatchObject({ ok: true });
  });

  it("goes through when the id is only a word in what Ben sends", () => {
    const m = shared();
    m.did("Ann", remove);
    m.did("Ann", wall("w", 9000));
    expect(m.send("Ben", { type: "create_level", levelId: "L2", name: "w", elevationMm: 4000 }, m.seen)).toMatchObject({ ok: true });
    expect(m.send("Ben", { type: "create_sheet", sheetId: "s", number: "w", name: "w" }, m.seen)).toMatchObject({ ok: true });
  });

  it("goes through when Ben made the new one, or names something else", () => {
    const m = shared();
    m.did("Ann", remove);
    m.did("Ben", wall("w", 9000));
    expect(m.send("Ben", thicker, m.seen)).toMatchObject({ ok: true });
    const other = shared();
    const seen = other.did("Ann", wall("v", 4000));
    other.did("Ann", remove);
    other.did("Ann", wall("w", 9000));
    expect(other.send("Ben", { ...thicker, elementIds: ["v"] }, seen)).toMatchObject({ ok: true });
    expect(other.send("Ben", { type: "set_element_values", elementIds: ["v"], values: { "fire.rating": "w" } }, seen)).toMatchObject({ ok: true });
  });
});
