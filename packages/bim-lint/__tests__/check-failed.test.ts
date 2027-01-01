/**
 * @jest-environment node
 *
 * A check that crashes says so, beside the document checks in
 * document-check-failed.test.ts. Each case breaks what one rule reads. The
 * crash used to go to the console only, so the model read as clean.
 */
import { asElementId, ELEMENT_KIND_POINT, elementsOfKind, underlayVectorsIdOf, underlayVectorsOf, withUpgradePolicy, type BimElement, type Command, type DrawingUnderlay, type PartTypeDefinition, type UnderlayVectorsRecord } from "@permitzip/bim-kernel";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ALL_RULES, isNotChecked, lintEdit, LintEngine, type Finding, type RuleContext, type RuleDef } from "../src";
import { config, Model } from "./fixtures";
import { straightPiece } from "../../bim-kernel/__tests__/fixtures/j9-pieces";

const fault = (): never => { throw new Error("injected fault"); };
const stock = (ruleId: string): RuleDef => {
  const rule = ALL_RULES.find((r) => r.id === ruleId);
  if (!rule) throw new Error(`no rule ${ruleId}`);
  return rule;
};
/** The stock rule, reading through a changed context. */
const through = (ruleId: string, change: (ctx: RuleContext) => Partial<RuleContext>): RuleDef => {
  const rule = stock(ruleId);
  return { ...rule, run: (ctx, el) => rule.run({ ...ctx, ...change(ctx) }, el) };
};
const check = (m: Model, rules?: readonly RuleDef[]): Finding[] => {
  const engine = rules ? new LintEngine(rules) : new LintEngine();
  engine.build(m.head);
  return engine.check({ config: config({ ruleset: "issue", include_linked: false }) });
};

let logged: jest.SpyInstance;
beforeEach(() => { logged = jest.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => logged.mockRestore());

/** A part whose formula reads a parameter it doesn't have, which an older or hand-edited file can hold. */
const broken = { formula: "missing + 1" };
const piece = (id: string, over: Partial<PartTypeDefinition> = {}): BimElement => ({ id: asElementId(id), version: 1, authoredRev: {}, kind: "part_type", definition: { ...straightPiece(`${id} type`), ...over } } as BimElement);
const place = (m: Model, id: string, typeId: string, x: number) => m.ok({ type: "place_part", partId: id, typeId, levelId: "lvl-1", position: { x, y: 0 }, offsetMm: 1000, mark: id });

it("connector integrity: a connector whose formula can't be worked out is reported by every rule that reads it, on that part only", () => {
  const m = new Model();
  m.put(piece("ta"), piece("tb"));
  place(m, "A", "ta", 0);
  place(m, "B", "tb", 300);
  const rules = ["connector-touching-not-joined", "connector-end-type-mismatch"].map(stock);
  expect(check(m, rules)).toMatchObject([{ rule: "connector-touching-not-joined", elementIds: ["A", "B"] }]);
  m.put(piece("ta", { connectors: straightPiece("A").connectors.map((c) => ({ ...c, diameter: broken })) }));
  const found = check(m, rules);
  expect(found.map((f) => [f.rule, f.elementIds, f.subject]).sort()).toEqual([["connector-end-type-mismatch", ["A"], "not-checked"], ["connector-touching-not-joined", ["A"], "not-checked"]]);
  expect(found[0]?.message).toMatch(/^A's connections not checked\. The check failed: .*missing/);
});

it("connector integrity: a failure isn't remembered, so checking the same model again can succeed", () => {
  const m = new Model();
  m.put(piece("ta"));
  place(m, "A", "ta", 0);
  const id = "connector-touching-not-joined";
  expect(check(m, [through(id, () => ({ bodiesNear: fault }))]).filter(isNotChecked)).toHaveLength(1);
  expect(check(m, [stock(id)])).toEqual([]);
});

it.each([
  { rule: "clash-hard", distance: 100 },
  { rule: "clash-soft", distance: 310 }, // 10 mm gap, less than the default inch of clearance
])("$rule: a part whose body breaks in an edit leaves its clash unknown, not resolved", ({ rule, distance }) => {
  const m = new Model();
  m.put(piece("ta"), piece("tb"));
  place(m, "A", "ta", 0);
  place(m, "B", "tb", distance);
  const engine = new LintEngine([stock(rule)]);
  engine.build(m.head);
  const options = { config: config({ ruleset: "issue", include_linked: false }) };
  expect(engine.check(options)).toMatchObject([{ rule, elementIds: ["A", "B"] }]);
  const edit = (el: BimElement) => {
    const before = m.head;
    m.put(el);
    return lintEdit(engine, { before, after: m.head, changedIds: [el.id], options, budgetMs: Infinity });
  };
  const block = edit(piece("ta", { geometry: [{ kind: "box", center: [0, 0, 0], size: [broken, 300, 300] }] }));
  expect(block).toMatchObject({ status: "ok", resolved: [], new: [{ rule }], reason: expect.stringMatching(/^A not checked for clashes\. The check failed: .*missing/) });
  // Mended, the failure clears and the clash is back.
  edit(piece("ta"));
  expect(engine.check(options)).toMatchObject([{ rule, elementIds: ["A", "B"] }]);
  expect(engine.check(options).some(isNotChecked)).toBe(false);
});

it("zero-flow-terminal: an air terminal whose connectors can't be resolved", () => {
  const m = new Model();
  m.placeDiffuser("d-1", { x: 0, y: 0 });
  const rule = stock("zero-flow-terminal");
  const found = check(m, [{ ...rule, run: (ctx, el) => rule.run(ctx, new Proxy(el, { get: (t, k) => (k === "values" ? fault() : Reflect.get(t, k)) })) }]);
  expect(found).toMatchObject([{ rule: "zero-flow-terminal", elementIds: ["d-1"], subject: "not-checked", message: "D-1 not checked for airflow. The check failed: injected fault" }]);
});

describe("off-linked-drawing", () => {
  const linked = (hiddenLayers: string[] = []) => {
    const m = new Model();
    const ok = (command: Command) => withUpgradePolicy(() => true, () => m.ok(command));
    ok({
      type: "place_underlay", underlayId: "cad", levelId: "lvl-1", source: { format: "dxf", provider: "local.cad", ref: "synthetic/A-101.dxf", name: "A-101.dxf" },
      placement: { kind: "level", levelId: "lvl-1" }, calibration: { method: "cad_units", unit: "mm" },
      vectors: { cadUnit: "mm", layers: [{ name: "A-WALL", visible: true }], segments: [[-500, 220, 3500, 220, 0]], bounds: { minX: -500, minY: -2000, maxX: 3500, maxY: 2000 } },
    } as Command);
    ok({ type: "create_element", elementId: "w1", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } } as Command);
    const [cad] = elementsOfKind(m.head.elements, "drawing_underlay");
    if (cad) m.put({ ...cad, hiddenLayers });
    return m;
  };
  const rules = [stock("off-linked-drawing")];

  it("reports a drawing whose linework can't be read, once, and not every wall", () => {
    const m = linked();
    const cad = m.head.elements.cad as DrawingUnderlay;
    const vectors = underlayVectorsOf(m.head.elements, cad);
    const vecId = underlayVectorsIdOf(cad);
    if (!vectors) throw new Error("Fixture vectors missing");
    const broken = { ...vectors, segments: [null as never, ...vectors.segments] };
    if (vecId) {
      const vecRec = m.head.elements[vecId] as UnderlayVectorsRecord;
      m.put({ ...vecRec, vectors: broken });
    } else {
      m.put({ ...cad, vectors: broken });
    }
    const found = check(m, rules);
    expect(found).toMatchObject([{ rule: "off-linked-drawing", elementIds: ["cad"], subject: "not-checked" }]);
    expect(found[0]?.message).toMatch(/^Walls and columns not checked against A-101\.dxf\. The check failed: /);
  });

  it("stays quiet when every layer is hidden: there is nothing to compare against", () => {
    expect(check(linked(), rules)).toHaveLength(1);
    expect(check(linked(["A-WALL"]), rules)).toEqual([]);
  });
});

it("clash-hard: an add-on body that can't be read is named, since no pair can mention it", () => {
  let failing = true;
  const pack = definePack({ id: "checkfail", name: "Check fail", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(ELEMENT_KIND_POINT, [{ kind: "checkfail.ring", label: "Ring", solid: () => (failing ? fault() : null) }]),
  ]);
  withPackSet(PackSet.create([pack]), () => {
    const m = new Model();
    m.put({ id: asElementId("ring"), version: 1, authoredRev: {}, kind: "checkfail.ring", levelId: asElementId("lvl-1") } as unknown as BimElement);
    const unread = () => check(m, [stock("clash-hard")]).filter(isNotChecked);
    expect(unread()).toMatchObject([{ rule: "clash-hard", elementIds: ["ring"] }]);
    failing = false;
    expect(unread()).toEqual([]);
  });
});

it("clash-hard: a wall whose stored position isn't a number is named, until it is mended", () => {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "w1", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } } as Command));
  const good = m.head.elements.w1 as Extract<BimElement, { kind: "wall" }>;
  m.put({ ...good, start: { x: NaN, y: 0 } });
  expect(check(m, [stock("clash-hard")])).toMatchObject([{ rule: "clash-hard", elementIds: ["w1"], subject: "not-checked", message: expect.stringContaining("Its position or size isn't a number.") }]);
  m.put(good);
  expect(check(m, [stock("clash-hard")]).some(isNotChecked)).toBe(false);
});

it("a one-line that can't be drawn: phantom-utility says so, in a full check and when an edit might have changed it", () => {
  const m = new Model();
  m.placeRtu("rtu-1", { x: 0, y: 0 });
  m.ok({ type: "create_view", viewId: "v-one-line", name: "Power", viewType: "detail", props: { diagram: { kind: "one_line", hints: {} } } } as Command);
  const view = m.head.elements["v-one-line"] as Extract<BimElement, { kind: "view" }>;
  m.put({ ...view, props: { ...view.props, diagram: { kind: "one_line", get hints() { return fault(); } } } } as BimElement);
  const engine = new LintEngine();
  engine.build(m.head);
  const said = expect.objectContaining({ rule: "phantom-utility", elementIds: ["v-one-line"], message: "One-line Power not checked for utilities. The check failed: injected fault" });
  const options = { config: config({ ruleset: "issue", include_linked: false }) };
  expect(engine.check(options)).toContainEqual(said);
  // Only the part changed. What the diagram reads isn't known, so it is checked again.
  expect(engine.run({ box: null, documents: [], changed: ["rtu-1"] }, options)).toContainEqual(said);
});
