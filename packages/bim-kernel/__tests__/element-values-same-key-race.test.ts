/**
 * @jest-environment node
 *
 * Two sessions set values on the same element from the same base revision
 * (the I-09 race). The kernel's commit policy is "competing authored values
 * conflict, no last-write-wins": the same key set to different values must
 * refuse the later write and name who saved first, while different keys on
 * the same element keep merging cleanly. Same session, same value and
 * someone else's earlier write you already saw are not conflicts.
 *
 * Fails before the fix: `set_element_values` recorded no authored write, so
 * the second session's value silently replaced the first.
 */
import { commandSchema, planCommit, withUpgradePolicy, type Changeset, type CommandRequest, type ModelState } from "../src";
import { twoLevels } from "./a13a-fixtures";

type RawCommand = { readonly type: string } & Readonly<Record<string, unknown>>;
const NOW = () => "2026-12-10T00:00:00.000Z";
let seq = 0;

function request(base: number, command: RawCommand, name: string): CommandRequest {
  seq += 1;
  return { idempotencyKey: `race-${name}-${seq}`, baseRevision: base, actor: { id: name.toLowerCase(), name, kind: "human" }, command: commandSchema.parse(command) };
}

/** A wall with a fire rating and a mark, at the revision both sessions start from. */
function start(): { head: ModelState; log: Changeset[] } {
  const m = twoLevels("race");
  m.ok({ type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "1 HR", "arch.finish": "paint" } });
  return { head: m.head, log: [...m.log] };
}

function submit(state: { head: ModelState; log: Changeset[] }, base: number, command: RawCommand, name: string) {
  const d = withUpgradePolicy(() => true, () => planCommit(state.head, state.log.filter((cs) => cs.revision > base), request(base, command, name), NOW, state.log));
  if (d.ok) {
    state.head = d.model;
    state.log.push(d.changeset);
  }
  return d;
}

const valuesOf = (m: ModelState, id: string) => (m.elements[id] as { values?: Record<string, unknown> } | undefined)?.values ?? {};

describe("element values: per-key conflicts (I-09)", () => {
  it("the same key set to different values from the same base conflicts, and the first value stays", () => {
    const s = start();
    const base = s.head.revision;
    const a = submit(s, base, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "2 HR" } }, "Priya");
    expect(a.ok).toBe(true);
    const b = submit(s, base, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "3 HR" } }, "Avery");
    expect(b.ok).toBe(false);
    if (b.ok) return;
    expect(b.error.code).toBe("conflict");
    expect(b.error.message).toMatch(/Priya changed w1 values\.fire\.rating while you were editing/);
    expect(b.conflict?.withActor.name).toBe("Priya");
    expect(valuesOf(s.head, "w1")["fire.rating"]).toBe("2 HR");
  });

  it.each([[null, "3 HR"], ["3 HR", null]] as const)(
    "preserves the first author's intent when a set and clear race (%s, %s)",
    (first, second) => {
      const s = start();
      const base = s.head.revision;
      const change = (value: string | null) => ({ type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": value } });
      expect(submit(s, base, change(first), "Priya").ok).toBe(true);
      const rejected = submit(s, base, change(second), "Avery");
      expect(rejected).toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(valuesOf(s.head, "w1")["fire.rating"]).toBe(first ?? undefined);
    },
  );

  it("two writers who both clear a key agree even from the same base", () => {
    const s = start();
    const base = s.head.revision;
    const clear = { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": null } };
    expect(submit(s, base, clear, "Priya").ok).toBe(true);
    expect(submit(s, base, clear, "Avery").ok).toBe(true);
    expect(valuesOf(s.head, "w1")).not.toHaveProperty(["fire.rating"]);
  });

  it("control: different keys on the same element from the same base both commit", () => {
    const s = start();
    const base = s.head.revision;
    expect(submit(s, base, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "2 HR" } }, "Priya").ok).toBe(true);
    expect(submit(s, base, { type: "set_element_values", elementIds: ["w1"], values: { "arch.finish": "tile" } }, "Avery").ok).toBe(true);
    expect(valuesOf(s.head, "w1")).toMatchObject({ "fire.rating": "2 HR", "arch.finish": "tile" });
  });

  it("control: the same value, the same session, or a write already seen is not a conflict", () => {
    const s = start();
    const base = s.head.revision;
    expect(submit(s, base, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "2 HR" } }, "Priya").ok).toBe(true);
    // Avery agrees with what Priya saved.
    expect(submit(s, base, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "2 HR" } }, "Avery").ok).toBe(true);
    // Avery, now on the current head, changes it again: Priya's write was seen.
    expect(submit(s, s.head.revision, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "3 HR" } }, "Avery").ok).toBe(true);
    const sameSessionBase = s.head.revision;
    expect(submit(s, sameSessionBase, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "4 HR" } }, "Avery").ok).toBe(true);
    expect(submit(s, sameSessionBase, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "3 HR" } }, "Avery").ok).toBe(true);
    expect(valuesOf(s.head, "w1")["fire.rating"]).toBe("3 HR");
  });

  it("undo stays element-scoped: once someone else has changed the element, any key, undo refuses and names them", () => {
    // Per-key conflicts are for concurrent writes. Undo is coarser on purpose: it puts the whole element back as it
    // was, so it refuses whenever someone else has changed that element since, even on a different key.
    for (const theirKey of ["fire.rating", "arch.finish"]) {
      const s = start();
      const mine = submit(s, s.head.revision, { type: "set_element_values", elementIds: ["w1"], values: { "fire.rating": "2 HR" } }, "Priya");
      if (!mine.ok) throw new Error(mine.error.message);
      expect(submit(s, s.head.revision, { type: "set_element_values", elementIds: ["w1"], values: { [theirKey]: "Avery's" } }, "Avery").ok).toBe(true);
      const undo = submit(s, s.head.revision, { type: "undo", revision: mine.changeset.revision }, "Priya");
      expect(undo.ok).toBe(false);
      if (undo.ok) return;
      expect(undo.error.message).toMatch(/Avery changed this since/);
      expect(valuesOf(s.head, "w1")[theirKey]).toBe("Avery's");
    }
  });
});
