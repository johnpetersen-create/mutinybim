/**
 * @jest-environment node
 *
 * Property: an engine told what each edit changed (`advance`) finds exactly
 * what a fresh engine built on the same revision finds, over random edit
 * sequences (place, move, raise, route, delete), with the linked building in.
 * The same must hold for the near-edit scope the lint block reads.
 */
import { asElementId, withUpgradePolicy, type BimElement, type Command } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ALL_RULES, LintEngine, lintEdit, mergeProposalChecks } from "../src";
import { config, FT, IN, linkedBuilding, Model, RETURN, SUPPLY } from "./fixtures";
import { IndexState } from "../src/index-state";
import { partsReadingFloors } from "../src/rules/packs/footprint";

function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ids = (findings: ReadonlyArray<{ id: string }>) => findings.map((f) => f.id).sort();

describe("advance equals a full rebuild", () => {
  for (const seed of [7, 21, 1984]) {
    it(`seed ${seed}: 40 random edits`, () => {
      const rnd = prng(seed);
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
      const m = new Model();
      const linked = [linkedBuilding()];
      const engine = new LintEngine();
      engine.build(m.head, linked);
      const cfg = config({ ruleset: "issue" });
      const parts: string[] = [];
      let applied = 0;
      const kinds = new Set<string>();
      for (let step = 0; step < 40; step++) {
        const roll = rnd();
        const segments = Object.values(m.head.elements).filter((e) => e.kind === "run_segment").map((e) => e.id as string);
        let command: Command;
        if (roll < 0.25 || parts.length === 0) {
          const pid = `rtu-${step}`;
          const r = m.placeRtu(pid, { x: (rnd() * 80 - 10) * FT, y: (rnd() * 50 - 5) * FT }, Math.round(rnd() * 3) * 6 * IN - 6 * IN);
          parts.push(pid);
          engine.advance(m.head, r);
          applied += 1;
        } else {
          if (roll < 0.45) command = { type: "move_elements", ids: [pick(parts)], delta: { x: (rnd() * 20 - 10) * FT, y: (rnd() * 20 - 10) * FT } };
          else if (roll < 0.55) command = { type: "move_elements", ids: [pick(parts)], delta: { x: 0, y: 0 }, dzMm: (rnd() * 4 - 2) * FT };
          else if (roll < 0.8) {
            const x0 = rnd() * 50;
            const y0 = rnd() * 35;
            const horizontal = rnd() < 0.5;
            command = {
              type: "route_run",
              idPrefix: `run-${step}`,
              levelId: rnd() < 0.5 ? "lvl-1" : "lvl-roof",
              domain: "duct",
              size: { shape: "rect", width: (12 + Math.round(rnd() * 12)) * IN, height: 12 * IN },
              elevationMm: (rnd() < 0.5 ? 9 : -1.5) * FT,
              system: rnd() < 0.5 ? SUPPLY : RETURN,
              points: [
                { x: x0 * FT, y: y0 * FT },
                horizontal ? { x: (x0 + 15) * FT, y: y0 * FT } : { x: x0 * FT, y: (y0 + 15) * FT },
              ],
            };
          } else if (segments.length > 0 && roll < 0.9) command = { type: "delete_elements", ids: [pick(segments)], policy: "disconnect" };
          else {
            const victim = pick(parts);
            command = { type: "delete_elements", ids: [victim], policy: "cascade" };
          }
          const r = m.try(command);
          if (typeof r === "string") continue;
          kinds.add(command.type);
          if (command.type === "delete_elements") for (const d of command.ids) parts.splice(parts.indexOf(d), parts.includes(d) ? 1 : 0);
          engine.advance(m.head, r);
          applied += 1;
        }
        const fresh = new LintEngine();
        fresh.build(m.head, linked);
        expect(ids(engine.check({ config: cfg }))).toEqual(ids(fresh.check({ config: cfg })));
      }
      expect(applied).toBeGreaterThan(25);
      expect([...kinds].sort()).toEqual(["delete_elements", "move_elements", "route_run"]);
    });
  }

  /*
   * A scoped run skips work that can't report: pair-only rules on elements
   * outside pairsFrom, and elements whose kind has no rule to run. The
   * reference engine runs the same rules with nothing skippable (no rule is
   * pair-only, and a silent rule applies to every kind), so every element in
   * scope is read and every rule is called. The findings must be identical,
   * field for field and in order, before and after each edit.
   */
  for (const seed of [3, 1001]) {
    it(`seed ${seed}: a scoped run finds exactly what a run that skips nothing finds`, () => {
      const rnd = prng(seed);
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
      const m = new Model();
      const linked = [linkedBuilding()];
      const fast = new LintEngine();
      const reference = new LintEngine([...ALL_RULES.map((r) => ({ ...r, pairsOnly: false })), { id: "test-silent", version: 1, pack: "coordination", severity: "info", title: "Reads every element", scope: "element", run: () => undefined }]);
      fast.build(m.head, linked);
      reference.build(m.head, linked);
      const cfg = config({ ruleset: "issue" });
      const parts: string[] = [];
      let compared = 0;
      for (let step = 0; step < 30; step++) {
        const before = m.head;
        const roll = rnd();
        let changed: string[] | string;
        if (roll < 0.2 || parts.length === 0) {
          const pid = `rtu-${step}`;
          changed = m.placeRtu(pid, { x: (rnd() * 80 - 10) * FT, y: (rnd() * 50 - 5) * FT }, Math.round(rnd() * 3) * 6 * IN - 6 * IN);
          parts.push(pid);
        } else if (roll < 0.3) {
          const pid = `diffuser-${step}`;
          changed = m.placeDiffuser(pid, { x: rnd() * 50 * FT, y: rnd() * 35 * FT });
          parts.push(pid);
        } else if (roll < 0.55) {
          changed = m.try({ type: "move_elements", ids: [pick(parts)], delta: { x: (rnd() * 20 - 10) * FT, y: (rnd() * 20 - 10) * FT }, ...(rnd() < 0.3 ? { dzMm: (rnd() * 4 - 2) * FT } : {}) });
        } else {
          const x0 = rnd() * 50;
          const y0 = rnd() * 35;
          changed = m.try({
            type: "route_run",
            idPrefix: `run-${step}`,
            levelId: rnd() < 0.5 ? "lvl-1" : "lvl-roof",
            domain: "duct",
            size: { shape: "rect", width: (12 + Math.round(rnd() * 12)) * IN, height: 12 * IN },
            elevationMm: (rnd() < 0.5 ? 9 : -1.5) * FT,
            system: rnd() < 0.5 ? SUPPLY : RETURN,
            points: [
              { x: x0 * FT, y: y0 * FT },
              rnd() < 0.5 ? { x: (x0 + 15) * FT, y: y0 * FT } : { x: x0 * FT, y: (y0 + 15) * FT },
            ],
          });
        }
        if (typeof changed === "string") continue;
        const after = m.head;
        const scopeOf = (e: LintEngine) => ({ ...e.scopeFor(changed as string[], e.boxesIn(before, changed as string[]), e.boxesIn(after, changed as string[]), cfg.scope_radius_ft * FT), pairsFrom: changed as string[] });
        const was = fast.run(scopeOf(fast), { config: cfg });
        expect(was).toEqual(reference.run(scopeOf(reference), { config: cfg }));
        fast.advance(after, changed);
        reference.advance(after, changed);
        const now = fast.run(scopeOf(fast), { config: cfg, previous: before, editedByAgent: true });
        expect(now).toEqual(reference.run(scopeOf(reference), { config: cfg, previous: before, editedByAgent: true }));
        expect(fast.check({ config: cfg, ids: changed })).toEqual(reference.check({ config: cfg, ids: changed }));
        compared += 1;
      }
      expect(compared).toBeGreaterThan(20);
      expect(fast.check({ config: cfg })).toEqual(reference.check({ config: cfg }));
      expect(fast.check({ config: cfg }).some((f) => f.rule === "clash-hard" || f.rule === "clash-soft")).toBe(true);
    });
  }

  it("the near-edit scope matches a fresh engine's too", () => {
    const m = new Model();
    const linked = [linkedBuilding()];
    const engine = new LintEngine();
    engine.build(m.head, linked);
    const first = m.duct("sa", SUPPLY, [[10, 10], [50, 10]], 9);
    engine.advance(m.head, first);
    const changed = m.duct("ra", RETURN, [[30, 0], [30, 30]], 9);
    engine.advance(m.head, changed);
    const fresh = new LintEngine();
    fresh.build(m.head, linked);
    const scope = (e: LintEngine) => e.scopeFor(changed, [], e.boxesIn(m.head, changed), 10 * FT);
    expect(ids(engine.run(scope(engine), { config: config() }))).toEqual(ids(fresh.run(scope(fresh), { config: config() })));
    expect(ids(engine.run(scope(engine), { config: config() })).some((x) => x.startsWith("clash-hard:"))).toBe(true);
  });
});

/*
 * A quick check is told only what changed. Ceilings have no clash body, and a floor says whether a unit 200 ft away is
 * inside the building, so what an edit to one changes can lie outside the edit's own scope. Whatever a full check gains
 * or loses by such an edit, the quick checks must too.
 */
describe("a quick check of a changed ceiling or floor finds what a full check does", () => {
  beforeAll(() => installFirstPartyAddOns());

  const rect = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x = 0, y = 0]) => ({ x: x * FT, y: y * FT }));
  const cfg = config({ ruleset: "issue", max_findings: 500 });
  const full = (m: Model) => {
    const engine = new LintEngine();
    engine.build(m.head);
    return engine;
  };

  /** Makes the edit and compares each quick check with a full one. Null when the model refuses it. */
  function edit(m: Model, held: LintEngine, command: Command) {
    const before = m.head;
    const was = new Set(ids(full(m).check({ config: cfg })));
    const changedIds = m.try(command);
    if (typeof changedIds === "string") return null;
    const engine = full(m);
    const now = engine.check({ config: cfg });
    const added = ids(now).filter((id) => !was.has(id));
    const has = new Set(ids(now));
    const quick = engine.check({ config: cfg, ids: changedIds });
    // Nothing of its own, and nothing missing.
    expect(ids(quick).filter((id) => !has.has(id))).toEqual([]);
    expect(added.filter((id) => !ids(quick).includes(id))).toEqual([]);
    const block = lintEdit(held, { before, after: m.head, changedIds, options: { config: cfg }, budgetMs: Infinity });
    // The block lists the farthest findings last and stops at 2 KB.
    if (!block.truncated) expect(block.new).toHaveLength(added.length);
    expect(block.resolved).toEqual([...was].filter((id) => !has.has(id)).sort());
    return { added, resolved: block.resolved, quick: ids(quick), changedIds };
  }

  const ceilingOver = (ceilingId: string, heightMm: number, outline = rect(0, 0, 60, 20), levelId = "lvl-1"): Command => ({ type: "create_ceiling", ceilings: [{ ceilingId, levelId, heightMm, outline }] });

  it("finds a ceiling lowered onto a duct, and clears it when the ceiling goes back up or is deleted", () => {
    withUpgradePolicy(() => true, () => {
      const m = new Model();
      const duct = m.duct("sa", SUPPLY, [[0, 10], [60, 10]], 10).find((id) => m.head.elements[id]?.kind === "run_segment") ?? "";
      m.ok(ceilingOver("ceiling", 12 * FT));
      const held = full(m);
      const lowered = edit(m, held, { type: "edit_ceiling", ceilingId: "ceiling", heightMm: 10.5 * FT });
      const [finding = ""] = lowered?.added ?? [];
      expect(lowered?.added).toEqual([expect.stringMatching(/^duct-ceiling-clearance:/)]);
      // The check on a model pull request lists it too.
      expect(mergeProposalChecks(m.head, ["ceiling"]).top).toContainEqual(expect.objectContaining({ rule: "duct-ceiling-clearance", elementIds: ["ceiling", duct] }));
      // Control: checking just the duct always found it.
      expect(ids(held.check({ config: cfg, ids: [duct] }))).toContain(finding);
      expect(edit(m, held, { type: "edit_ceiling", ceilingId: "ceiling", heightMm: 12 * FT })?.resolved).toEqual([finding]);
      expect(edit(m, held, { type: "edit_ceiling", ceilingId: "ceiling", heightMm: 10.5 * FT })?.added).toEqual([finding]);
      expect(edit(m, held, { type: "delete_elements", ids: ["ceiling"], policy: "disconnect" })?.resolved).toEqual([finding]);
    });
  });

  it("stays quiet for a ceiling that keeps clear, is beside the duct, or is on another level", () => {
    withUpgradePolicy(() => true, () => {
      const m = new Model();
      m.duct("sa", SUPPLY, [[0, 10], [60, 10]], 10);
      m.ok(ceilingOver("ceiling", 14 * FT));
      const held = full(m);
      const quiet = { added: [], resolved: [] };
      expect(edit(m, held, { type: "edit_ceiling", ceilingId: "ceiling", heightMm: 12 * FT })).toMatchObject(quiet);
      expect(edit(m, held, ceilingOver("beside", 10.5 * FT, rect(0, 30, 60, 50)))).toMatchObject(quiet);
      expect(edit(m, held, ceilingOver("upstairs", 10.5 * FT, rect(0, 0, 60, 20), "lvl-roof"))).toMatchObject(quiet);
    });
  });

  const floor = (kind: string, elementId: string, outline = rect(0, 0, 20, 20), levelId = "lvl-1"): Command => ({ type: "create_element", kind, elementId, levelId, placement: { kind: "area", outline }, size: { thicknessMm: 150 } });

  for (const kind of ["slab", "architecture.roof"]) {
    it(`finds the units a building's first ${kind} leaves outside, however far off`, () => {
      withUpgradePolicy(() => true, () => {
        const m = new Model();
        m.placeRtu("far", { x: 150 * FT, y: 10 * FT }, 0, "lvl-1");
        m.placeRtu("beyond", { x: 400 * FT, y: 10 * FT }, 0, "lvl-1");
        const held = full(m);
        const first = edit(m, held, floor(kind, "first"));
        // Past 200 ft there is no floor to compare with, so nothing is said of that unit.
        expect(first?.added).toEqual(["floating-equipment:far", "outside-building:far"]);
        expect(edit(m, held, { type: "delete_elements", ids: ["first"], policy: "disconnect" })?.resolved).toEqual(first?.added);
        edit(m, held, floor(kind, "first"));
        // A floor under it on any storey puts it inside.
        expect(edit(m, held, floor(kind, "overhead", rect(130, 0, 170, 20), "lvl-roof"))?.resolved).toContain("outside-building:far");
      });
    });
  }

  it("finds the units a building's first room leaves outside", () => {
    withUpgradePolicy(() => true, () => {
      const m = new Model();
      m.placeRtu("far", { x: 150 * FT, y: 10 * FT }, 0, "lvl-1");
      const before = m.head;
      const held = full(m);
      m.put({ id: asElementId("room"), kind: "room", version: 0, authoredRev: {}, number: "101", name: "Office", areaSqM: 37.2, outline: rect(0, 0, 20, 20), partition: { level: "Level 1", zone: "Z1", discipline: "architecture" } } as BimElement);
      const found = expect.arrayContaining(["floating-equipment:far", "outside-building:far"]);
      expect(ids(full(m).check({ config: cfg }))).toEqual(found);
      expect(ids(full(m).check({ config: cfg, ids: ["room"] }))).toEqual(found);
      expect(lintEdit(held, { before, after: m.head, changedIds: ["room"], options: { config: cfg }, budgetMs: Infinity }).new).toHaveLength(2);
    });
  });

  for (const seed of [5, 86, 2012]) {
    it(`seed ${seed}: 30 random ceiling and floor edits`, () => {
      withUpgradePolicy(() => true, () => {
        const rnd = prng(seed);
        const between = (a: number, b: number) => a + rnd() * (b - a);
        const m = new Model();
        for (let i = 0; i < 6; i++) m.placeRtu(`rtu-${i}`, { x: between(-40, 200) * FT, y: between(-20, 60) * FT }, Math.round(rnd() * 2) * FT, rnd() < 0.5 ? "lvl-1" : "lvl-roof");
        for (let i = 0; i < 4; i++) m.placeDiffuser(`diffuser-${i}`, { x: between(0, 60) * FT, y: between(0, 40) * FT });
        for (let i = 0; i < 6; i++) {
          const y = i * 7;
          m.duct(`run-${i}`, i % 2 ? SUPPLY : RETURN, [[between(0, 20), y], [between(30, 60), y]], between(8.5, 11), undefined, i < 4 ? "lvl-1" : "lvl-roof");
        }
        const held = full(m);
        const drawn = { ceiling: [] as string[], floor: [] as string[] };
        const seen = new Set<string>();
        let applied = 0;
        for (let step = 0; step < 30; step++) {
          const what = rnd() < 0.6 ? "ceiling" : "floor";
          const standing = drawn[what];
          const target = standing[Math.floor(rnd() * standing.length)];
          const id = `${what}-${step}`;
          const x = between(-10, 40), y = between(-10, 30);
          const outline = rect(x, y, x + between(5, 40), y + between(5, 25));
          const levelId = rnd() < 0.6 ? "lvl-1" : "lvl-roof";
          const roll = rnd();
          let command: Command;
          if (!target || roll < 0.35) command = what === "ceiling" ? ceilingOver(id, between(8, 12) * FT, outline, levelId) : floor(rnd() < 0.7 ? "slab" : "architecture.roof", id, outline, levelId);
          else if (roll < 0.6) command = { type: "delete_elements", ids: [target], policy: "disconnect" };
          else if (what === "ceiling") command = { type: "edit_ceiling", ceilingId: target, ...(rnd() < 0.7 ? { heightMm: between(8, 12) * FT } : { outline }) };
          else command = { type: "move_elements", ids: [target], delta: { x: between(-60, 60) * FT, y: between(-30, 30) * FT } };
          const answer = edit(m, held, command);
          if (!answer) continue;
          applied += 1;
          if (!target || roll < 0.35) standing.push(id);
          else if (command.type === "delete_elements") standing.splice(standing.indexOf(target), 1);
          for (const finding of [...answer.added, ...answer.resolved]) seen.add(finding.split(":")[0] ?? "");
        }
        expect(applied).toBeGreaterThan(20);
        expect([...seen]).toEqual(expect.arrayContaining(["duct-ceiling-clearance", "outside-building", "floating-equipment"]));
      });
    });
  }

  it("queries each stack once through all heights, without spanning distant floors", () => {
    withUpgradePolicy(() => true, () => {
      const m = new Model();
      m.placeRtu("west-near", { x: 10 * FT, y: 10 * FT }, 0, "lvl-1");
      m.placeRtu("middle", { x: 1500 * FT, y: 10 * FT }, 0, "lvl-1");
      m.placeRtu("east-near", { x: 3010 * FT, y: 10 * FT }, 0, "lvl-1");
      const index = new IndexState(m.head.elements);
      index.buildAll();
      const stack = (x: number) => Array.from({ length: 50 }, (_, i) => ({
        min: { x: x * FT, y: 0, z: i * 3000 - 150 },
        max: { x: (x + 20) * FT, y: 20 * FT, z: i * 3000 },
      }));
      jest.spyOn(index, "floorBoxes").mockReturnValue([...stack(0), ...stack(3000)]);
      const queries = jest.spyOn(index, "elementsMeeting");
      const parts = [...partsReadingFloors(index, ["slabs"])];
      expect(parts.map((el) => el.id).sort()).toEqual(["east-near", "west-near"]);
      const columns = queries.mock.calls.filter(([box]) => box.min.z === -Infinity && box.max.z === Infinity);
      expect(columns).toHaveLength(2);
      expect(columns.map(([box]) => box.min.x).sort((x, y) => x - y)).toEqual([0, 3000 * FT]);
    });
  });

  it("does not wake equipment between floors far apart on one storey", () => {
    withUpgradePolicy(() => true, () => {
      const m = new Model();
      m.placeRtu("west-near", { x: 100 * FT, y: 10 * FT }, 0, "lvl-1");
      m.placeRtu("middle", { x: 1500 * FT, y: 10 * FT }, 0, "lvl-1");
      m.placeRtu("east-near", { x: 3100 * FT, y: 10 * FT }, 0, "lvl-1");
      m.ok(floor("slab", "west", rect(0, 0, 20, 20)));
      m.ok(floor("slab", "east", rect(3000, 0, 3020, 20)));
      const state = new IndexState(m.head.elements);
      state.buildAll();
      expect([...partsReadingFloors(state, ["west", "east"])].map((e) => e.id).sort()).toEqual(["east-near", "west-near"]);
      // A floor between them whose reach meets neither still wakes only what it reaches.
      m.ok(floor("slab", "between", rect(1490, 0, 1510, 20)));
      const more = new IndexState(m.head.elements);
      more.buildAll();
      expect([...partsReadingFloors(more, ["west", "between", "east"])].map((e) => e.id).sort()).toEqual(["east-near", "middle", "west-near"]);
    });
  });
});
