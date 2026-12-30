/**
 * @jest-environment node
 *
 * `set_wall_cut` (issue #2365): make, change and remove a recess, and every reason it is refused.
 */
import { commandSchema, executeCommand, measureElement, planCommit, recessNotes, wallCutsOf, WALLS_CUTS_FEATURE, withUpgradePolicy, type Command, type Wall, type WallCut } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const box = { kind: "recess", face: "left", fromMm: 1000, toMm: 1800, bottomMm: 500, topMm: 1500, depthMm: 100 };
const set = (over: Record<string, unknown> = {}, cutId = "r"): { type: string; wallId: string; cutId: string; cut: Record<string, unknown> } => ({ type: "set_wall_cut", wallId: "w-1", cutId, cut: { ...box, ...over } });
const drop = (cutId = "r") => ({ type: "set_wall_cut", wallId: "w-1", cutId, cut: null });
const without = (key: string): ReturnType<typeof set> => ({ ...set(), cut: Object.fromEntries(Object.entries(box).filter(([k]) => k !== key)) });
const wallOf = (m: Log): Wall => {
  const el = element(m.head, "w-1");
  if (el.kind !== "wall") throw new Error("not a wall");
  return el;
};
const cutsOf = (m: Log): readonly WallCut[] => wallOf(m).cuts ?? [];
const said = (m: Log, command: Record<string, unknown>): readonly string[] => {
  const res = withUpgradePolicy(() => true, () => executeCommand(m.head, commandSchema.parse(command)));
  return res.ok ? res.summary ?? [] : [res.error.message];
};
/** Edit the stored wall as a merge or an older edit could have left it. */
const store = (m: Log, over: Record<string, unknown>): void => {
  m.head = { ...m.head, elements: { ...m.head.elements, "w-1": { ...wallOf(m), ...over } as Wall } };
};
const door = (s: number, id = "d") => ({ type: "create_hosted", elementId: id, kind: "opening", openingType: "door", mark: id.toUpperCase(), hostId: "w-1", s, side: 1, size: { widthMm: 900, heightMm: 2100 } });

/** One wall w-1, 6 m long, 200 thick and 3 m high. */
function wall(size: Record<string, unknown> = {}): Log {
  const m = twoLevels("wall-cut-command");
  m.ok({ type: "create_element", kind: "wall", elementId: "w-1", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000, ...size } });
  return m;
}

describe("set_wall_cut", () => {
  it("adds, changes and removes a recess, leaves the rest of the wall alone, and undoes", () => {
    const m = wall();
    const before = wallOf(m);
    const volume = () => measureElement(m.head.elements, wallOf(m))?.values["qto.volume"] ?? NaN;
    const whole = volume();
    expect(said(m, set())).toEqual([`Added recess r in Wall w-1: 3.937" into its left face, from 3'-3 3/8" to 5'-10 7/8" along it, 1'-7 11/16" to 4'-11 1/16" above its foot`]);
    m.ok(set());
    expect(wallOf(m)).toEqual({ ...before, version: wallOf(m).version, authoredRev: { "cuts.r": m.head.revision }, cuts: [{ id: "r", ...box }] });
    expect(whole - volume()).toBeCloseTo(0.8 * 1 * 0.1, 9);
    m.ok(set({ face: "right", fromMm: 3000, toMm: 4000 }, "s"));
    expect(said(m, set({ depthMm: 50 }))[0]).toMatch(/^Changed recess r in Wall w-1: 1.969"/);
    m.ok(set({ depthMm: 50 }));
    expect(cutsOf(m).map((c) => c.id)).toEqual(["r", "s"]);
    expect(cutsOf(m)[0]).toEqual({ id: "r", ...box, depthMm: 50 });
    m.ok(drop());
    expect(cutsOf(m).map((c) => c.id)).toEqual(["s"]);
    const last = m.ok(drop("s"));
    expect(wallOf(m)).not.toHaveProperty("cuts");
    m.ok({ type: "undo", revision: last.revision });
    expect(cutsOf(m).map((c) => c.id)).toEqual(["s"]);
  });

  it("runs to an end whose distance is left out, and follows that end", () => {
    const m = wall();
    expect(said(m, without("toMm"))[0]).toContain(`from 3'-3 3/8" to its end`);
    expect(said(m, without("fromMm"))[0]).toContain(`from its start to 5'-10 7/8" along it`);
    m.ok(without("toMm"));
    expect(cutsOf(m)[0]).not.toHaveProperty("toMm");
    m.ok({ type: "move_line_end", elementId: "w-1", end: "end", to: { x: 7000, y: 0 } });
    expect(wallCutsOf(m.head.elements, wallOf(m)).recesses[0]).toMatchObject({ a: 1000, b: 7000 });
  });

  it.each([
    ["past the end", { fromMm: 5500, toMm: 6200 }, /run past the edge of the wall, which is 19'-8 3\/16" long and 9'-10 1\/16" high there; .*leave out its from or to and it runs to that end/],
    ["before the start", { fromMm: -10 }, /run past the edge/],
    ["wholly off the wall", { fromMm: 7000, toMm: 8000 }, /run past the edge/],
    ["below the foot", { bottomMm: -20 }, /run past the edge of the wall at its foot; start it at the wall's foot or higher/],
    ["over the top", { topMm: 3001 }, /run past the edge/],
    ["backwards along the wall", { fromMm: 1800, toMm: 1000 }, /its to must be more than its from/],
    ["upside down", { bottomMm: 1500, topMm: 500 }, /needs its top above its bottom/],
    ["too shallow", { depthMm: 4 }, /too shallow: it has to be at least 0.197" deep/],
    ["too narrow", { toMm: 1000.5 }, /too narrow: it has to be at least 0.039" high and as long along the wall/],
    ["too low", { topMm: 500.5 }, /too low: it has to be at least 0.039" high/],
    ["a negative depth", { depthMm: -100 }, /at least 0.197" deep/],
    ["right through", { depthMm: 200 }, /almost no wall behind it: make it at most 0'-7 5\/8" deep/],
  ])("refuses one %s", (_what, over, words) => {
    const m = wall();
    expect(m.refused(set(over))).toMatch(words);
    expect(wallOf(m)).not.toHaveProperty("cuts");
  });

  it("allows the deepest and shallowest that can be cut, and one exactly the wall's size", () => {
    for (const over of [{ depthMm: 195 }, { depthMm: 5 }, { fromMm: 0, toMm: 6000, bottomMm: 0, topMm: 3000 }]) expect(wall().submit(set(over)).ok).toBe(true);
  });

  it("refuses one that takes the last of the wall behind another, whichever was made first", () => {
    const m = wall();
    m.ok(set({ depthMm: 120 }));
    expect(m.refused(set({ face: "right", depthMm: 100 }, "s"))).toMatch(/Recess s in Wall w-1 would leave almost no wall behind it/);
    m.ok(set({ face: "right", depthMm: 70 }, "s"));
    // The first is read first, so it would switch the second off.
    expect(m.refused(set({ depthMm: 130 }))).toMatch(/almost no wall between it and recess s in the other face/);
  });

  it("refuses a door, a window or another wall in the way, by name", () => {
    const m = wall();
    m.ok(door(1500));
    expect(m.refused(set())).toBe("Recess r in Wall w-1 and door D would overlap; keep them clear of each other, or move or resize one of them first");
    m.ok({ type: "create_element", kind: "wall", elementId: "tee", levelId: "L1", placement: { kind: "line", start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 } }, size: { thicknessMm: 100, heightMm: 3000 } });
    expect(m.refused(set({ fromMm: 3500, toMm: 4500 }))).toBe("Recess r in Wall w-1 would leave a gap where Wall tee meets it; move the recess clear of that wall");
    m.ok(set({ fromMm: 3500, toMm: 4500, face: "right" }));
    m.ok(set({ fromMm: 1950, toMm: 3900, depthMm: 50 }, "beside"));
  });

  it("refuses another recess on the same face in the way, and names both", () => {
    const m = wall();
    m.ok(set());
    const words = "Recess s in Wall w-1 and recess r would overlap on the same face; keep them clear of each other, or move or resize one of them first";
    expect(m.refused(set({ fromMm: 1700, toMm: 2500 }, "s"))).toBe(words);
    expect(m.refused(set({ fromMm: 1700, toMm: 2500, depthMm: 40 }, "a"))).toMatch(/^Recess a in Wall w-1 and recess r would overlap on the same face/);
    const { toMm: _toMm, ...toEnd } = set({ fromMm: 1500 }, "s").cut;
    expect(m.refused({ ...set({}, "s"), cut: toEnd })).toBe(words);
    // Touching along an edge, above it, and in the other face are all clear.
    m.ok(set({ fromMm: 1800, toMm: 2500 }, "beside"));
    m.ok(set({ bottomMm: 1500, topMm: 2000 }, "above"));
    m.ok(set({ face: "right", depthMm: 50 }, "behind"));
    // Moving or growing one into another is refused as well; setting it to what it is isn't.
    expect(m.refused(set({ toMm: 1900 }))).toMatch(/recess r in Wall w-1 and recess beside would overlap/i);
    m.ok(set({ depthMm: 90 }));
  });

  it("lets two that already overlap on one face be moved apart step by step, but not further together", () => {
    const m = wall();
    store(m, { cuts: [{ id: "r", ...box }, { id: "s", ...box, fromMm: 1500, toMm: 2500 }] });
    expect(m.refused(set({ toMm: 1900 }))).toMatch(/would overlap on the same face/);
    m.ok(set({ toMm: 1700 }));
    m.ok(set({ toMm: 1700, depthMm: 60 }));
    m.ok(set({ toMm: 1500 }));
    expect(m.refused(set({ toMm: 1600 }))).toMatch(/would overlap on the same face/);
  });

  it("leaves one where a merge left two by the same id", () => {
    const m = wall();
    store(m, { cuts: [{ id: "r", ...box }, { id: "s", ...box, fromMm: 3000, toMm: 3500 }, { id: "r", ...box, fromMm: 4000, toMm: 4500 }] });
    m.ok(set({ depthMm: 60 }));
    expect(cutsOf(m).map((c) => c.id)).toEqual(["r", "s"]);
    store(m, { cuts: [{ id: "r", ...box }, { id: "r", ...box, fromMm: 4000, toMm: 4500 }] });
    m.ok(drop());
    expect(wallOf(m)).not.toHaveProperty("cuts");
  });

  it("lets one that already overlaps a door shrink out of it, step by step, but not grow", () => {
    const m = wall();
    m.ok(door(1500));
    store(m, { cuts: [{ id: "r", ...box }] });
    expect(m.refused(set({ topMm: 1600 }))).toMatch(/would overlap/);
    m.ok(set({ topMm: 1400 }));
    m.ok(set({ depthMm: 60, topMm: 1400 }));
    m.ok(set({ fromMm: 1960, toMm: 2500 }));
    // Another one gets no such leave.
    expect(m.refused(set({}, "s"))).toMatch(/Recess s in Wall w-1 and door D would overlap/);
  });

  it("refuses curved and glazed walls and a wall that is full", () => {
    const curved = wall();
    store(curved, { placement: { kind: "path", segments: [] } });
    expect(said(curved, set())).toEqual(["Wall w-1 is curved, and only a straight wall can have a recess"]);
    const glazed = wall();
    glazed.ok(set());
    glazed.ok({ type: "set_element_values", elementIds: ["w-1"], values: { "architecture.wall_function": "CURTAIN" } });
    expect(glazed.refused(set())).toMatch(/curtain or glazed wall, so there is no solid wall to cut a recess into; change its wall function first/);
    const typed = wall();
    typed.ok({ type: "create_element_type", typeId: "wt", name: "Type", forKinds: ["wall"], values: { "architecture.wall_function": "CURTAIN" } });
    typed.ok({ type: "set_element_type", elementIds: ["w-1"], typeId: "wt" });
    expect(typed.refused(set())).toMatch(/change its type first/);
    glazed.ok(drop());
    const full = wall();
    store(full, { cuts: Array.from({ length: 64 }, (_, i) => ({ id: `c${i}`, ...box, fromMm: i * 50, toMm: i * 50 + 40 })) });
    expect(full.refused(set({ fromMm: 5000, toMm: 5500 }))).toMatch(/already has 64 cuts/);
    full.ok(set({ fromMm: 0, toMm: 40, depthMm: 20 }, "c0"));
  });

  it("keeps cuts it can't read, and removes one it doesn't know only when asked", () => {
    const m = wall();
    const odd = [null, { id: "n", kind: "niche", size: 3 }] as unknown as WallCut[];
    store(m, { cuts: odd });
    m.ok(set());
    expect(cutsOf(m)).toEqual([...odd, { id: "r", ...box }]);
    expect(m.refused(set({ fromMm: 3000, toMm: 3500 }, "n"))).toMatch(/of a kind this version doesn't know; give the recess another id/);
    expect(m.refused(drop("nope"))).toBe("Wall w-1 has no recess nope to remove; it has n, r");
    m.ok(drop("n"));
    expect(cutsOf(m)).toHaveLength(2);
    store(m, { cuts: "damaged" });
    expect(m.refused(set())).toMatch(/recesses can't be read/);
    expect(wall().refused(drop())).toMatch(/it has none/);
    // Nothing is stored there: the same as no list at all.
    store(m, { cuts: null });
    expect(m.refused(drop())).toMatch(/it has none/);
    m.ok(set());
    expect(cutsOf(m)).toHaveLength(1);
  });

  it("refuses a peer that would draw the wall whole, a locked wall, another kind and an unknown field", () => {
    const m = wall();
    expect(m.refused(set(), (feature) => feature !== WALLS_CUTS_FEATURE)).toMatch(/can't be saved yet: the model server, or a page open on this model, is an older version/);
    m.ok(door(4000));
    expect(m.refused({ ...set(), wallId: "d" })).toMatch(/not a wall|wall/);
    expect(commandSchema.safeParse(set({ bogus: 1 })).success).toBe(false);
    expect(commandSchema.safeParse(set({}, "bad id!")).success).toBe(false);
    m.ok({ type: "lock_elements", elementIds: ["w-1"], state: "existing", reason: "As built" });
    expect(m.refused(set())).toMatch(/lock/i);
  });

  it("stops only the command for that peer: an undo, a copy and a merge of a recess that exists still land", () => {
    const older = (feature: string): boolean => feature !== WALLS_CUTS_FEATURE;
    const m = wall();
    m.ok(set());
    m.ok({ type: "copy_to_levels", ids: ["w-1"], targets: [{ levelId: "L2", idMap: { "w-1": "w-2" } }] }, older);
    expect(element(m.head, "w-2")).toMatchObject({ cuts: [{ id: "r" }] });
    const removed = m.ok(drop());
    m.ok({ type: "undo", revision: removed.revision }, older);
    expect(cutsOf(m)).toHaveLength(1);
    const record = { ...wallOf(m), cuts: [...cutsOf(m), { id: "s", ...box, fromMm: 3000, toMm: 3500 }] };
    const merged = withUpgradePolicy(older, () => executeCommand(m.head, { type: "merge_branch_part" } as never, { mergeLanding: { writes: [{ elementId: record.id, record }], add: [], remove: [] } } as never));
    expect(merged).toMatchObject({ ok: true, model: { elements: { "w-1": { cuts: [{ id: "r" }, { id: "s" }] } } } });
  });

  it("measures from the foot of a wall raised off its level, and the message gives the height there", () => {
    const m = wall();
    m.ok({ type: "set_element_placement", elementId: "w-1", placement: { kind: "line", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, startOffsetMm: 500, endOffsetMm: 500, lateral: "center", vertical: "bottom" } });
    m.ok(set({ bottomMm: 0, topMm: 3000 }));
    expect(m.refused(set({ topMm: 3100 }))).toMatch(/9'-10 1\/16" high/);
  });

  it("two people: the same recess conflicts, two recesses land, and a drag from before it lands too", () => {
    const m = wall();
    const base = m.head.revision;
    const first = m.ok(set());
    const from = (command: Record<string, unknown>) => withUpgradePolicy(() => true, () => planCommit(m.head, [first], {
      actor: { id: "u2", kind: "human", name: "Second" }, baseRevision: base, idempotencyKey: "race", command: commandSchema.parse(command) as Command,
    }));
    expect(from(set({ depthMm: 60 }))).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(from(set())).toMatchObject({ ok: true });
    expect(from(set({ fromMm: 3000, toMm: 3500 }, "s"))).toMatchObject({ ok: true });
    const dragged = from({ type: "move_line_end", elementId: "w-1", end: "start", to: { x: 400, y: 0 } });
    expect(dragged).toMatchObject({ ok: true, model: { elements: { "w-1": { cuts: [{ id: "r", fromMm: 600, toMm: 1400 }] } } } });
  });

  describe("a recess that wasn't there before the edit", () => {
    const batch = (...commands: readonly object[]) => ({ type: "batch_edits", label: "Edits", commands });
    const thick = (thicknessMm: number) => ({ type: "set_element_thickness", elementIds: ["w-1"], thicknessMm });
    const endAt = (x: number) => ({ type: "move_line_end", elementId: "w-1", end: "end", to: { x, y: 0 } });
    const notes = (m: Log, command: Record<string, unknown>): readonly string[] => said(m, command).filter((line) => line.startsWith("Recess"));
    const gone = (why: string): string => `Recess r in Wall w-1 isn't cut, because ${why}; it is kept, and comes back if it fits again`;
    const PARTLY = "Recess r in Wall w-1 runs past the edge of the wall, so only part of it is cut";

    it("is named when the same batch leaves it uncut or cut off, and only then", () => {
      expect(notes(wall(), batch(set(), thick(90)))).toEqual([gone("it would leave almost no wall behind it")]);
      expect(notes(wall(), batch(set(), endAt(1400)))).toEqual([PARTLY]);
      expect(notes(wall(), batch(set(), endAt(900)))).toEqual([gone("it is past the edge of the wall")]);
      expect(notes(wall(), batch(set(), { type: "set_element_values", elementIds: ["w-1"], values: { "architecture.wall_function": "CURTAIN" } }))).toEqual([gone("the wall is a curtain or glazed wall")]);
      expect(notes(wall(), batch(set(), thick(90), thick(200)))).toEqual([]);
      expect(notes(wall(), batch(set(), thick(90), drop()))).toEqual([]);
      expect(notes(wall(), set())).toEqual([]);
    });

    it("is named when undoing its removal brings it back cut off or uncut", () => {
      for (const [x, words] of [[1400, PARTLY], [900, gone("it is past the edge of the wall")]] as const) {
        const m = wall();
        m.ok(set());
        m.ok(endAt(x));
        const before = m.head;
        const removed = m.ok(drop());
        const bare = m.head;
        const cs = m.ok({ type: "undo", revision: removed.revision });
        expect(cutsOf(m)).toHaveLength(1);
        expect(recessNotes(bare, m.head, cs.elements.map((e) => e.id))).toEqual([words]);
        // The wall as it was says nothing new.
        expect(recessNotes(before, m.head, ["w-1"])).toEqual([]);
      }
    });

    it("names five at most when a wall comes in with more", () => {
      const m = wall();
      const cuts = Array.from({ length: 8 }, (_, i) => ({ ...box, id: `r${i}`, fromMm: 7000 + i * 100, toMm: 7050 + i * 100 })) as unknown as readonly WallCut[];
      const before = m.head;
      store(m, { cuts });
      const told = recessNotes(before, m.head, ["w-1"]);
      expect(told).toHaveLength(6);
      expect(told[5]).toBe("3 more changes to recesses; run the model checks to see which don't fit");
    });

    it("names what is lost before what is cut again, also when there are more than five", () => {
      const m = wall();
      const spoiled = Array.from({ length: 6 }, (_, i) => ({ ...box, id: `r${i}`, depthMm: 500, fromMm: 100 + i * 700, toMm: 700 + i * 700 }));
      const lost = { ...box, id: "z", fromMm: 5000, toMm: 5500 };
      store(m, { cuts: [...spoiled, lost] as unknown as readonly WallCut[] });
      const before = m.head;
      store(m, { cuts: [...spoiled.map((c) => ({ ...c, depthMm: 100 })), { ...lost, depthMm: 500 }] as unknown as readonly WallCut[] });
      const told = recessNotes(before, m.head, ["w-1"]);
      expect(told[0]).toMatch(/^Recess z in .* is no longer cut/);
      expect(told[1]).toMatch(/^Recess r0 in .* is cut again/);
      expect(told).toHaveLength(6);
    });
  });
});
