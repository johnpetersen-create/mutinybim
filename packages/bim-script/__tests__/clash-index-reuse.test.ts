/**
 * @jest-environment node
 *
 * The check after a save reads the clashes of the model before it and after it. The second index takes over the body
 * of each part the save left alone, which is most of what an index costs. It must answer exactly as an index built from
 * nothing: the same bodies, and the same findings in the same order, whatever the edit was. So must an index that is
 * moved along by the edit.
 */
import { hash } from "node:crypto";
import type { TriangleMesh } from "@permitzip/bim-geometry";
import { addImportedBodyFallback, exampleFoldingLeaves, isPartModel3, type PartTypeDefinition, CLASS_POINT, CLASS_SOLIDS_POINT, DEFAULT_SETTINGS, executeCommand, importedBodiesChanged, withUpgradePolicy, type BimElement, type Command, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { modelInForce, contribute, definePack, PACK_CONTRACT_VERSION, PackSet, setModelStateBinder, withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { finish, keepingShapes, KeptShapes, lintEdit, LintEngine, mergeProposalChecks, mergeProposalChecksAsync, ProposalCheckReuse, readLintConfig, type ModelShapes } from "@permitzip/bim-lint";
import { landedDiff, verifyLanded, verifyLandedInTurns, type VerifyLandedInput } from "../src";
import { clashSteps, evaluateClashes, evaluateTrialClashes, type ClashIndexReuse, type TrialClashIndex } from "../src/kit-checks";

/** Enough for the index to pause at least once. */
const PARTS = 40;

/** Where the brace was each time it was worked out. */
const drawnAt: number[] = [];

const standsAt = (record: unknown) => (record as { standsAt?: string } | undefined)?.standsAt;

/** An add-on whose bracing stands wherever the wall it names stands: its body reads a record its own does not hold. */
const bracing = (reachMm: number) => PackSet.create([definePack({ id: "zzbr", name: "ZZ bracing", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
  contribute(CLASS_POINT, [{ id: "zzbr.brace", label: "Brace (test)", parent: "arch.component", discipline: "structure" }]),
  contribute(CLASS_SOLIDS_POINT, [{
    classId: "zzbr.brace", label: "Brace",
    solids: (el, ctx) => {
      // The wall it names, or the one that wall sends it on to.
      const first = standsAt(el) ?? "w1";
      const wall = ctx.elements[standsAt(ctx.elements[first]) ?? first];
      if (wall?.kind !== "wall") return null;
      const { x, y } = wall.start;
      drawnAt.push(x);
      return [{ shape: { form: "prism", role: "architecture", category: "structure", outline: [{ x, y }, { x: x + reachMm, y }, { x: x + reachMm, y: y + 200 }, { x, y: y + 200 }], z0: ctx.floorMm, z1: ctx.floorMm + 2000 } }];
    },
  }]),
])]);
const SHORT = bracing(600);
const LONG = bracing(1500);

const place = (id: string, x: number, y = 0, levelId = "l1") => ({ type: "place_part", partId: id, typeId: "cabinet", levelId, position: { x, y }, mark: id });
const cabinet = {
  familyName: "Cabinet", typeName: "Standard", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 600, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
  source: { kind: "builtin", libraryVersion: "test" },
};

function apply(model: ModelState, ...commands: unknown[]): ModelState {
  return commands.reduce<ModelState>((at, command) => {
    const made = withUpgradePolicy(() => true, () => withModelStatePacks(at, () => executeCommand(at, command as Command)));
    if (!made.ok) throw new Error(made.error.message);
    return made.model;
  }, model);
}

/** A model as another session reads it: equal records, none of them the same object. */
const reread = (model: ModelState): ModelState => JSON.parse(JSON.stringify(model)) as ModelState;
type Records = Record<string, BimElement>;
function changed(model: ModelState, change: (records: Record<string, Record<string, unknown>>) => void): ModelState {
  const next = reread(model);
  change(next.elements as never);
  return next;
}

let base: ModelState;
let undoBinder: () => void;
beforeAll(() => {
  // The brace on a wall reaches farther once the model's own record says so, as an add-on switched on or off would do.
  undoBinder = setModelStateBinder((model) => ("long" in model.elements ? LONG : SHORT));
  const empty: ModelState = { modelId: "reuse", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  base = apply(empty,
    { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "l2", name: "Level 2", elevationMm: 4000 },
    { type: "create_element", kind: "wall", elementId: "w1", levelId: "l1", placement: { kind: "line", start: { x: 0, y: 5000 }, end: { x: 4000, y: 5000 } }, size: { heightMm: 3000, thicknessMm: 150 } },
    { ...place("p-0", 0), partType: cabinet },
    ...Array.from({ length: PARTS - 1 }, (_, i) => place(`p-${i + 1}`, (i + 1) * 550, 0, i % 4 === 3 ? "l2" : "l1")),
    place("p-by-wall", 1100, 5600),
  );
  const brace = { id: "brace", kind: "component", classId: "zzbr.brace", version: 1, authoredRev: {}, category: "generic", levelId: "l1", position: { x: 300, y: 5100 }, size: { x: 600, y: 200, z: 2000 }, partition: { level: "Level 1", zone: "*", discipline: "structure" } };
  base = { ...base, elements: { ...base.elements, brace: brace as never } };
});
afterAll(() => undoBinder());
afterEach(() => jest.restoreAllMocks());

/** Watches how many parts are read from their type to index `model`: each reads the type's geometry. */
function watchParts(model: ModelState): { readonly model: ModelState; readonly read: () => number } {
  const type = model.elements["cabinet"];
  if (type?.kind !== "part_type") throw new Error("the model has no cabinet type");
  let reads = 0;
  const { geometry } = type.definition;
  const definition = Object.defineProperty({ ...type.definition }, "geometry", { enumerable: true, get: () => (reads++, geometry) });
  return { model: { ...model, elements: { ...model.elements, cabinet: { ...type, definition } } }, read: () => reads };
}

const OPTIONS = { ruleset: "coordination", types: ["hard", "self", "clearance", "dedicated_space", "ceiling"] } as const;
const LINKED: LinkedSurfaceSource[] = [{
  modelId: "ref", label: "Shell", discipline: "architecture",
  elements: Array.from({ length: 6 }, (_, i) => ({ globalId: `g${i}`, name: `W${i}`, ifcClass: "IFCWALL", kind: "wall", box: [i * 2000, -100, 0, i * 2000 + 150, 100, 3000] })),
} as unknown as LinkedSurfaceSource];

function check(model: ModelState, scope: "touched" | "all", ids: readonly string[], linked: LinkedSurfaceSource[] | undefined, reuse: ClashIndexReuse) {
  const findings = withModelStatePacks(model, () => finish(clashSteps(model, { ...OPTIONS, scope }, ids.filter((id) => id in model.elements), undefined, linked, reuse)));
  return { findings, bodies: bodiesIn(reuse.last, model) };
}

const bodiesIn = (engine: LintEngine | undefined, model: ModelState) => Object.keys(model.elements).flatMap((id) => {
  const body = engine?.localBody(id);
  return body ? [{ id, kind: body.kind, layer: body.layer, box: body.box }] : [];
});

const first = (model: ModelState): ModelState => {
  const added = apply(model, place("a-first", 300, 300));
  const { "a-first": made, ...rest } = added.elements as Records;
  return { ...added, elements: { "a-first": made, ...rest } as never };
};
const moveAll = (model: ModelState) => changed(model, (records) => {
  for (const [id, record] of Object.entries(records)) if (record.kind === "part") record.position = { x: Number(id.replace(/\D/g, "") || 9) * 560, y: 40 };
});

const put = (record: Record<string, unknown> | undefined, x: number, y: number) => Object.assign(record ?? {}, { start: { x, y }, end: { x: x + 4000, y } });

/** The edit, and how many parts it leaves alone. */
const EDITS: [name: string, edit: (model: ModelState) => ModelState, kept: number][] = [
  ["a part moved", (m) => apply(m, { type: "move_elements", ids: ["p-3"], delta: { x: 200, y: 0 } }), PARTS],
  ["a part added", (m) => apply(m, place("z-last", 300, 300)), PARTS + 1],
  ["a part added ahead of the others", first, PARTS + 1],
  ["a part deleted", (m) => changed(m, (r) => { delete r["p-3"]; }), PARTS],
  ["a part marked deleted", (m) => changed(m, (r) => { if (r["p-3"]) r["p-3"].deleted = true; }), PARTS],
  ["a type edit that reaches every part", (m) => changed(m, (r) => { (r.cabinet as { definition: { geometry: unknown } }).definition.geometry = [{ kind: "box", center: [0, 0, 300], size: [900, 600, 600] }]; }), 0],
  ["a level raised", (m) => changed(m, (r) => { if (r.l2) r.l2.elevationMm = 200; }), PARTS + 1 - 9],
  ["a part on another level", (m) => changed(m, (r) => { if (r["p-3"]) r["p-3"].levelId = "l2"; }), PARTS],
  ["a view cropped", (m) => apply(m, { type: "create_view", viewId: "v1", name: "Plan", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 9000, y: 9000 } }, props: { level: "Level 1", scale: 96 } }), PARTS + 1],
  ["a part demolished in a phase", (m) => changed(m, (r) => { if (r["p-3"]) r["p-3"].phaseDemolished = "phase-new"; }), PARTS],
  ["a part given a structural class", (m) => changed(m, (r) => { if (r["p-3"]) r["p-3"].classId = "structure"; }), PARTS],
  ["the wall an add-on's body stands on moved", (m) => changed(m, (r) => { put(r.w1, 900, 5400); }), PARTS + 1],
  ["an add-on switched", (m) => changed(m, (r) => { r.long = { ...r.l2, id: "long", name: "Level 3", elevationMm: 8000 }; }), 0],
  ["every part moved, as a merge might", moveAll, 0],
];

describe.each(["touched", "all"] as const)("an index that takes over the parts an edit left alone, scope %s", (scope) => {
  it.each(EDITS)("answers as one built from nothing after %s", (_name, edit, kept) => {
    for (const [from, to] of [[base, edit(base)], [edit(base), base]] as const) {
      for (const linked of [undefined, LINKED]) {
        const [before, after] = [reread(from), reread(to)];
        const diff = landedDiff(before, after);
        const ids = [...diff.created, ...diff.changed, ...diff.deleted, ...diff.stillDeleted];
        const reuse: ClashIndexReuse = { changedIds: new Set(ids) };
        check(before, "all", ids, linked, reuse);
        const again = check(after, scope, ids, linked, reuse);
        // Nothing is left of the save on this side: no check ran, so there is no index to compare.
        if (scope === "touched" && ids.every((id) => !(id in after.elements))) continue;
        const fresh = check(reread(to), scope, ids, linked, { changedIds: new Set() });
        expect(again).toEqual(fresh);
        expect(again.bodies.length).toBeGreaterThanOrEqual(PARTS);
      }
    }
    // The comparison would pass without taking anything over, so count that too.
    const after = reread(edit(base));
    const count = (reuse?: ClashIndexReuse) => {
      const { model, read } = watchParts(after);
      withModelStatePacks(model, () => finish(new LintEngine().buildSteps(model, [], reuse?.last && { engine: reuse.last, changedIds: reuse.changedIds })));
      return read();
    };
    const diff = landedDiff(base, after);
    const reuse: ClashIndexReuse = { changedIds: new Set([...diff.created, ...diff.changed, ...diff.deleted, ...diff.stillDeleted]) };
    check(base, "all", [], undefined, reuse);
    const all = count();
    const parts = Object.values(after.elements).filter((el) => el.kind === "part").length;
    expect(count(reuse)).toBe(all - (all / parts) * kept);
  });
});

describe("an index moved along by an edit", () => {
  const config = readLintConfig({ ruleset: "coordination" });
  const answer = (engine: LintEngine, model: ModelState) => ({ findings: engine.check({ config }), bodies: bodiesIn(engine, model) });
  const built = (model: ModelState) => {
    const engine = new LintEngine();
    engine.build(model);
    return engine;
  };
  const idsBetween = (before: ModelState, after: ModelState) => {
    const diff = landedDiff(before, after);
    return [...diff.created, ...diff.changed, ...diff.deleted, ...diff.stillDeleted];
  };

  it.each(EDITS)("stands where one built from nothing does after %s, and after undoing it", (_name, edit) => {
    const after = edit(base);
    const engine = built(base);
    // What a check works out is kept for the next one.
    answer(engine, base);
    for (const [from, to] of [[base, after], [after, base], [base, after]] as const) {
      engine.advance(to, idsBetween(from, to));
      expect(answer(engine, to)).toEqual(answer(built(reread(to)), to));
    }
  });

  it("counts a body among those an edit moves only when it did", () => {
    const wall = changed(base, (r) => { put(r.w1, 900, 5400); });
    const taller = changed(base, (r) => { if (r.w1) r.w1.height = 3500; });
    const engine = built(base);
    expect(engine.withTypedInstances(["w1"], base, wall)).toEqual(["w1", "brace"]);
    // The brace reads this wall too, but stands where it did.
    expect(engine.withTypedInstances(["w1"], base, taller)).toEqual(["w1"]);
    // Asking moved nothing.
    expect(answer(engine, base)).toEqual(answer(built(base), base));
  });

  it.each([
    ["it is changed to stand on another wall", "brace"],
    ["its wall sends it on to another", "w1"],
  ] as const)("follows what a body reads now, once %s", (_name, id) => {
    const start = changed(base, (r) => { r.w2 = put({ ...r.w1, id: "w2" }, 0, 9000); });
    const turned = changed(start, (r) => { Object.assign(r[id] ?? {}, { standsAt: "w2" }); });
    const wall = changed(turned, (r) => { put(r.w2, 900, 5400); });
    const engine = built(start);
    engine.advance(turned, [id]);
    expect(answer(engine, turned)).toEqual(answer(built(reread(turned)), turned));
    engine.advance(wall, ["w2"]);
    expect(answer(engine, wall)).toEqual(answer(built(reread(wall)), wall));
    expect(engine.localBody("brace")?.box.min).toMatchObject({ x: 900, y: 5400 });
  });

  it("knows a body at its new height after its level moves", () => {
    const raised = changed(base, (r) => { Object.assign(r.l1 ?? {}, { elevationMm: 200 }); Object.assign(r.w1 ?? {}, { height: 3200 }); });
    const taller = changed(raised, (r) => { Object.assign(r.w1 ?? {}, { height: 3500 }); });
    const engine = built(base);
    engine.advance(raised, ["l1", "w1"]);
    expect(engine.localBody("brace")?.box.min.z).toBe(200);
    expect(engine.withTypedInstances(["w1"], raised, taller)).toEqual(["w1"]);
  });

  it("can take the first move's work ahead of it", () => {
    const wall = changed(base, (r) => { put(r.w1, 900, 5400); });
    const engine = built(base);
    drawnAt.length = 0;
    finish(engine.readyToMoveSteps());
    expect(drawnAt).toEqual([0]);
    engine.advance(wall, ["w1"]);
    // Nothing was read at the old place again.
    expect(drawnAt.slice(1)).not.toContain(0);
    expect(drawnAt).toContain(900);
    expect(answer(engine, wall)).toEqual(answer(built(reread(wall)), wall));
  });
});

describe("one index for many trial copies", () => {
  const options = (model: ModelState) => ({ ids: Object.keys(model.elements), types: ["hard", "clearance", "dedicated_space"] as const, includeLinked: true });
  const tried = (model: ModelState, trials: TrialClashIndex) => withModelStatePacks(model, () => evaluateTrialClashes(model, options(model), trials));
  const fresh = (model: ModelState) => withModelStatePacks(model, () => evaluateClashes(model, options(model)));

  it("answers for each copy as a check of its own does, and is built once", () => {
    // Copies of the model and of one another, as a search makes them. An add-on switched on indexes the model again, so it is left out.
    const copies = [base, ...EDITS.filter(([name]) => name !== "an add-on switched").flatMap(([, edit]) => [edit(base), base])];
    const expected = copies.map(fresh);
    expect(new Set(expected.map((f) => JSON.stringify(f))).size).toBeGreaterThan(3);
    const built = jest.spyOn(LintEngine.prototype, "buildSteps");
    const trials: TrialClashIndex = {};
    copies.forEach((copy, i) => expect(tried(copy, trials)).toEqual(expected[i]));
    expect(built).toHaveBeenCalledTimes(1);
  });

  it("answers for the linked models each check was given, and takes a new set of them without building again", () => {
    const cube = Object.values(base.elements).find((e) => e.id === "p-3");
    if (cube?.kind !== "part") throw new Error("Expected a cabinet");
    const linkAt = (dx: number): readonly LinkedSurfaceSource[] => {
      const x = cube.position.x + dx, y = cube.position.y;
      return [{ modelId: "linked", label: "Linked", elements: [{ globalId: "G1", name: "Beam", ifcClass: "IFCBEAM", kind: "beam", box: [x - 100, y - 100, 100, x + 100, y + 100, 300] }] }];
    };
    const on = linkAt(0), off = linkAt(90_000);
    const moved = apply(base, { type: "move_elements", ids: ["p-3"], delta: { x: 200, y: 0 } });
    const expected = ([[base, on], [moved, on], [moved, off], [base, on], [base, undefined]] as const).map(([model, links]) => [model, links, withModelStatePacks(model, () => evaluateClashes(model, options(model), [], undefined, links))] as const);
    const about = expected.map(([, , found]) => found.filter((f) => f.linked?.length).length > 0);
    expect(about).toEqual([true, true, false, true, false]);
    const built = jest.spyOn(LintEngine.prototype, "buildSteps");
    // Holding answers for repeated questions must still observe a changed link on the same host.
    const trials: TrialClashIndex = { keepAnswers: true };
    for (const [model, links, found] of expected) expect(withModelStatePacks(model, () => evaluateTrialClashes(model, options(model), trials, links))).toEqual(found);
    expect(built).toHaveBeenCalledTimes(1);
  });

  it("starts over after a check that stopped partway", () => {
    const trials: TrialClashIndex = {};
    tried(base, trials);
    const moved = apply(base, { type: "move_elements", ids: ["p-3"], delta: { x: 200, y: 0 } });
    jest.spyOn(LintEngine.prototype, "advance").mockImplementationOnce(() => { throw new Error("stopped"); });
    expect(() => tried(moved, trials)).toThrow("stopped");
    expect(trials.at).toBeUndefined();
    expect(tried(moved, trials)).toEqual(fresh(moved));
  });
});

describe("part boxes a host keeps between calls", () => {
  const store = (...limits: number[]) => new KeptShapes((text) => hash("sha512", text, "base64"), ...limits);
  const everyPart = PARTS + 1;
  /** One call: the model is read afresh, so no record in it is one an earlier call had. */
  const call = (model: ModelState, kept: ModelShapes | null) => {
    const at = reread(model);
    const engines: ClashIndexReuse = { changedIds: new Set() };
    const findings = withModelStatePacks(at, () => finish(keepingShapes(kept, clashSteps(at, OPTIONS, [], undefined, undefined, engines))));
    return { findings, bodies: bodiesIn(engines.last, at) };
  };
  /** The same call, and how many boxes it took from the ones kept. */
  const counted = (model: ModelState, kept: ModelShapes) => {
    const had = kept.work.reused;
    return { answer: call(model, kept), reused: kept.work.reused - had };
  };

  it("works out no box again for a model read twice at one revision", () => {
    const kept = store().of("m");
    const first = counted(base, kept);
    const second = counted(base, kept);
    expect([first.reused, second.reused]).toEqual([0, everyPart]);
    expect(first.answer).toEqual(call(base, null));
    expect(second.answer).toEqual(first.answer);
    expect(second.answer.findings.length).toBeGreaterThan(0);
  });

  it.each(EDITS)("answers as if nothing were kept after %s, and after undoing it", (_name, edit, left) => {
    const kept = store().of("m");
    const after = edit(base);
    call(base, kept);
    for (const [i, model] of [after, base, after].entries()) {
      const { answer, reused } = counted(model, kept);
      expect(answer).toEqual(call(model, null));
      // Exactly the parts the edit left alone: more would be an old box, fewer would be needless work.
      if (i === 0) expect(reused).toBe(left);
    }
  });

  it("does not take the revision's word for it: a branch reset and edited again to the same number", () => {
    const kept = store().of("m");
    const moved = { ...apply(base, { type: "move_elements", ids: ["p-3"], delta: { x: 200, y: 0 } }), revision: base.revision };
    call(base, kept);
    const { answer, reused } = counted(moved, kept);
    expect(reused).toBe(everyPart - 1);
    expect(answer).toEqual(call(moved, null));
    expect(answer).not.toEqual(call(base, null));
  });

  it("answers two readers of one revision from what each was given, in either order", () => {
    // The second reader gets one part elsewhere and is not given another at all.
    const other = changed(base, (r) => { if (r["p-3"]) r["p-3"].position = { x: 90_000, y: 0 }; delete r["p-7"]; });
    for (const order of [[base, other, base], [other, base, other]]) {
      const kept = store().of("m");
      for (const model of order) expect(call(model, kept)).toEqual(call(model, null));
    }
    const kept = store().of("m");
    call(base, kept);
    expect(call(other, kept).bodies.some(({ id }) => id === "p-7")).toBe(false);
  });

  it("keeps each model and branch apart", () => {
    const all = store();
    call(base, all.of("main"));
    expect(all.of("main").size).toBe(everyPart);
    expect(all.of("branch").size).toBe(0);
    expect(counted(base, all.of("branch")).reused).toBe(0);
  });

  it("holds digests and boxes, and no record a reader was given", () => {
    const kept = store().of("m");
    call(changed(base, (r) => { if (r["p-3"]) r["p-3"].note = "for the office only"; }), kept);
    const seen = new Set<unknown>();
    const texts: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") texts.push(value);
      if (typeof value !== "object" || value === null || seen.has(value) || value instanceof PackSet) return;
      seen.add(value);
      for (const inner of value instanceof Map ? [...value].flat() : Object.values(value)) walk(inner);
    };
    walk(kept);
    expect(texts.length).toBeGreaterThan(everyPart);
    expect(texts.join(" ")).not.toContain("office");
    expect([...seen].filter((value) => "kind" in (value as object))).toEqual([]);
  });

  // Inspect what the host still owns before another lookup can hide an overrun.
  const retained = (host: KeptShapes) => [...host["models"].values()].reduce((sum, entry) => sum + entry.size, 0);

  it("enforces the part budget as the second model fills, before another lookup", () => {
    const host = store(everyPart);
    call(base, host.of("first"));
    const second = host.of("second");
    expect(call(base, second)).toEqual(call(base, null));
    expect(retained(host)).toBe(everyPart);
    expect(counted(base, host.of("second")).reused).toBe(everyPart);
    expect(host.of("first").size).toBe(0);
  });

  it("accounts for trim, invalidation, replacement and stale work without charging them twice", () => {
    const host = store(everyPart + 1);
    const first = host.of("first");
    call(base, first);
    call(apply(base, { type: "move_elements", ids: ["p-3"], delta: { x: 200, y: 0 } }), first);
    importedBodiesChanged();
    expect(counted(base, first).reused).toBe(0);
    const few = changed(base, (r) => { for (const id of Object.keys(r)) if (id.startsWith("p-") && id !== "p-0") delete r[id]; });
    call(few, first);
    expect(first.size).toBe(1);
    const second = host.of("second");
    call(base, second);
    expect(retained(host)).toBe(everyPart + 1);
    expect(host.of("first")).toBe(first);
    // First is now the most recent. Growing it displaces second.
    call(base, first);
    const replacement = host.of("second");
    expect(replacement).not.toBe(second);
    second.trim({});
    call(base, replacement);
    expect(retained(host)).toBe(everyPart);
    expect(counted(base, host.of("second")).reused).toBe(everyPart);
  });

  it("keeps a single oversize model whole until another model displaces it", () => {
    const host = store(everyPart - 1);
    call(base, host.of("only"));
    expect(retained(host)).toBe(everyPart);
    expect(counted(base, host.of("only")).reused).toBe(everyPart);
    expect(host.of("next").size).toBe(0);
    expect(retained(host)).toBe(0);
  });

  it("lets go of parts long gone, and of the models checked longest ago", () => {
    const kept = store().of("m");
    call(base, kept);
    const few = changed(base, (r) => { for (const id of Object.keys(r)) if (id.startsWith("p-") && id !== "p-0") delete r[id]; });
    call(few, kept);
    expect(kept.size).toBe(1);
    const byParts = store(everyPart);
    for (const id of ["a", "b", "c"]) call(base, byParts.of(id));
    expect(byParts.of("c").size).toBe(everyPart);
    expect(byParts.of("a").size).toBe(0);
    const byModels = store(100_000, 2);
    for (const id of ["a", "b", "c"]) call(base, byModels.of(id));
    expect(byModels.of("c").size).toBe(everyPart);
    expect(byModels.of("a").size).toBe(0);
  });

  it("starts over when a shape file loads", () => {
    const kept = store().of("m");
    call(base, kept);
    importedBodiesChanged();
    expect(counted(base, kept).reused).toBe(0);
  });

  it("is in force for its own steps only, never for work in their pauses", () => {
    const kept = store().of("m");
    const steps = keepingShapes(kept, (function* () { yield; })());
    steps.next();
    const engine = new LintEngine();
    withModelStatePacks(base, () => engine.build(base));
    expect(kept.size).toBe(0);
    steps.return();
  });
});

it("reads every part again when a shape file loads between the two sides", () => {
  const reuse: ClashIndexReuse = { changedIds: new Set() };
  check(base, "all", [], undefined, reuse);
  const reads = () => {
    const { model, read } = watchParts(base);
    withModelStatePacks(model, () => finish(new LintEngine().buildSteps(model, [], reuse.last && { engine: reuse.last, changedIds: reuse.changedIds })));
    return read();
  };
  const taken = reads();
  importedBodiesChanged();
  expect(reads()).toBeGreaterThan(taken + PARTS);
});

describe("the check after a save", () => {
  function saved(): VerifyLandedInput {
    const after = reread(apply(base, { type: "move_elements", ids: ["p-by-wall"], delta: { x: 0, y: -500 } }));
    return { before: base, after, preview: { base, after, changedIds: ["p-by-wall"] } };
  }

  it("takes over the parts the save left alone, and finds what it introduced", () => {
    const input = saved();
    const { model, read } = watchParts(input.after);
    const after = { ...input, after: model, diff: landedDiff(input.before, input.after) };
    const build = jest.spyOn(LintEngine.prototype, "buildSteps");
    const verified = verifyLanded(after);
    expect(verified.verdict).toBe("verified with new findings");
    expect(verified.findings.note).toBeUndefined();
    expect(build).toHaveBeenCalledTimes(2);
    expect(build.mock.calls[1]?.[2]?.changedIds).toEqual(new Set(["p-by-wall"]));
    expect(read()).toBeGreaterThan(0);
  });

  it("still says so when only the side after the save runs out of time", async () => {
    const real = LintEngine.prototype.buildSteps;
    const now = performance.now.bind(performance);
    let late = 0;
    let builds = 0;
    // From the second index on, a second passes each time anyone looks at the clock.
    jest.spyOn(performance, "now").mockImplementation(() => now() + (builds < 2 ? 0 : (late += 1000)));
    jest.spyOn(LintEngine.prototype, "buildSteps").mockImplementation(function* (this: LintEngine, ...args) {
      builds += 1;
      yield* real.apply(this, args);
    });
    const verified = await verifyLandedInTurns(saved());
    expect(builds).toBe(2);
    expect(verified.findings).toMatchObject({ introduced: [], resolved: 0 });
    expect(verified.findings.note).toContain("The clash check did not finish");
    expect(verified.summary).toContain("saved, not checked for clashes");
  });
});

it("updates a clash box when a vendor body becomes available in this model without a global file event", async () => {
  const folding = exampleFoldingLeaves();
  const { model } = folding;
  if (!model || !isPartModel3(model)) throw new Error("folding leaves have bodies");
  const ref = { fileId: "file-1", format: "gltf" as const, contentHash: "sha256:fan", mmPerUnit: 1 };
  const def: PartTypeDefinition = { ...folding, model: { ...model, features: [...model.features, { kind: "imported", id: "fan", name: "Fan", operation: "join", body: ref, at: { x: 9000, y: 0, z: 0 } }], bodies: model.bodies.map((b) => (b.id === "second" ? { ...b, features: [...b.features, "fan"] } : b)) } };
  const fan: TriangleMesh = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]), triangleCount: 4, bounds: { min: [0, 0, 0], max: [10, 10, 10] } };
  // The file arrives without a word, as a previewed vendor body does, and only one of the two models holds it.
  let loadedFor: string | null = null;
  const release = addImportedBodyFallback({ body: () => (loadedFor !== null && modelInForce() === loadedFor ? fan : null) });
  try {
    const demo = changed(base, (records) => {
      if (records.cabinet) records.cabinet.definition = def;
    });
    const reach = changed(demo, (records) => {
      for (const id of Object.keys(records)) if (id.startsWith("p-") && id !== "p-0") delete records[id];
      if (!records.w1) throw new Error("missing obstacle");
      records.w1.start = { x: 9000, y: -500 };
      records.w1.end = { x: 9000, y: 500 };
    });
    const ids = ["p-0"];
    const reuse = new ProposalCheckReuse();
    const fresh = () => mergeProposalChecks(reach, ids);
    const keptCheck = () => mergeProposalChecks(reach, ids, { reuse });
    const baseline = keptCheck();
    expect(baseline.top.some(f => f.check === "clash" && f.elementIds.includes("w1"))).toBe(false);
    expect(keptCheck()).toEqual(baseline);
    expect(reuse.work.reused).toBe(1);
    loadedFor = reach.modelId;
    const loaded = fresh();
    expect(loaded.top.some(f => f.check === "clash" && f.elementIds.includes("w1"))).toBe(true);
    expect(keptCheck()).toEqual(loaded);
    loadedFor = null;
    expect(keptCheck()).toEqual(fresh());
    expect(keptCheck()).toEqual(baseline);
    const remote = new ProposalCheckReuse();
    await mergeProposalChecksAsync(reach, ids, { reuse: remote, run: async () => {
      loadedFor = reach.modelId;
      return baseline;
    } });
    expect(mergeProposalChecks(reach, ids, { reuse: remote })).toEqual(loaded);
    loadedFor = null;
    const read = (previous?: LintEngine) => withModelStatePacks(demo, () => {
      const engine = new LintEngine();
      finish(engine.buildSteps(demo, [], previous && { engine: previous, changedIds: new Set<string>() }));
      return engine;
    });
    const before = read();
    expect(before.localBody("p-0")?.box.max.x).toBe(2400);
    loadedFor = demo.modelId;
    const expected = read().localBody("p-0")?.box;
    expect(expected?.max.x).toBe(9010);
    const after = read(before);
    expect(after.localBody("p-0")?.box).toEqual(expected);
    // A source can also switch while indexing. Never reuse that type's mixed boxes on the next pass.
    const mixed = new LintEngine();
    const steps = mixed.buildSteps(demo);
    // Force a yield between batches even when the entire index fits in a single real-time burst.
    let clock = performance.now();
    const timer = jest.spyOn(performance, "now").mockImplementation(() => (clock += 100));
    try {
      expect(steps.next().done).toBe(false);
    } finally {
      timer.mockRestore();
    }
    loadedFor = null;
    finish(steps);
    // The first batch saw the vendor part and the last one saw the original body.
    expect(mixed.localBody("p-0")?.box).toEqual(expected);
    expect(mixed.localBody("p-by-wall")?.box).toEqual(before.localBody("p-by-wall")?.box);
    expect(read(mixed).localBody("p-0")?.box).toEqual(before.localBody("p-0")?.box);
    expect(read(after).localBody("p-0")?.box).toEqual(before.localBody("p-0")?.box);
    // Nor are boxes kept between calls taken for a part whose file came or went without a word.
    const shapes = new KeptShapes((text) => hash("sha512", text, "base64")).of(demo.modelId);
    const keeping = () => withModelStatePacks(demo, () => {
      const engine = new LintEngine();
      finish(keepingShapes(shapes, engine.buildSteps(demo)));
      return engine.localBody("p-0")?.box;
    });
    for (const [holder, box] of [[null, before.localBody("p-0")?.box], [demo.modelId, expected], [demo.modelId, expected], [null, before.localBody("p-0")?.box]] as const) {
      loadedFor = holder;
      expect(keeping()).toEqual(box);
    }
    // An index moved along by an edit elsewhere takes the file up too, and so does one whose model has not changed.
    const moved = changed(demo, (records) => { if (records.w1) records.w1.height = 3100; });
    for (const [to, ids] of [[moved, ["w1"]], [demo, []]] as const) {
      loadedFor = null;
      const kept = read();
      loadedFor = demo.modelId;
      kept.advance(to, ids);
      expect(kept.localBody("p-0")?.box).toEqual(expected);
      loadedFor = null;
      kept.advance(demo, ids);
      expect(kept.localBody("p-0")?.box).toEqual(before.localBody("p-0")?.box);
    }
    // The check of an edit has it on both sides, so what the file brought is not laid to the edit.
    const kept = read();
    loadedFor = demo.modelId;
    const boxes: number[] = [];
    const run = LintEngine.prototype.run;
    const watching = jest.spyOn(LintEngine.prototype, "run").mockImplementation(function (this: LintEngine, ...args) {
      boxes.push(this.localBody("p-0")?.box.max.x ?? 0);
      return run.apply(this, args);
    });
    lintEdit(kept, { before: demo, after: { ...moved, revision: (demo.revision + 1) as ModelState["revision"] }, changedIds: ["w1"], options: { config: readLintConfig({ ruleset: "coordination" }) }, budgetMs: 60_000 });
    watching.mockRestore();
    expect(boxes).toEqual([9010, 9010]);
  } finally {
    release();
  }
});
