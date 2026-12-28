/**
 * @jest-environment node
 *
 * A recess counts as read by every answer kept across edits. Change a recess, the wall's material or type, or a
 * neighbour that moves the wall's end, and its body, plan, quantities, printed sheet and routing findings are worked
 * out again.
 */
import {
  asElementId, buildSheetSceneFor, canonicalJson, changesBetween, draftElements, freezeElements, ReadIndex, takeoffTotals, withElementReads,
  type BimElement, type ModelState, type Wall, type WallRecess,
} from "../src";
import { elementSolid } from "../src/drawing/solids";
import { FindingLedger } from "../src/findings/ledger";
import { lineJoinPlanGraphics } from "../src/joins/plan";
import { projectMaterialRecordId } from "../src/materials";
import { measuredValue } from "../src/qto/measure";
import { carryRevision } from "../src/revision-carry";
import { element, Log, twoLevels } from "./a13a-fixtures";

type Elements = ModelState["elements"];

const WALLS = ["w-1", "w-2", "w-3", "w-4", "east", "south"];
const FINISH = "project.finish";
const TYPE = asElementId("wall-type");

const recess = (id: string, face: "left" | "right", fromMm: number, toMm: number, depthMm: number): WallRecess =>
  ({ id, kind: "recess", face, fromMm, toMm, bottomMm: 600, topMm: 2100, depthMm });
const finish = (category: string): BimElement => ({
  id: projectMaterialRecordId(FINISH), kind: "service_catalog", version: 1, authoredRev: {}, trade: "general",
  entry: { type: "material", id: FINISH, name: "Finish", color: "#f2efe8", category, pattern: category === "glazing" ? "glass" : "concrete" },
}) as unknown as BimElement;
const wallType = (wallFunction: string, more: Readonly<Record<string, unknown>> = {}): BimElement =>
  ({ id: TYPE, kind: "element_type", version: 1, authoredRev: {}, name: "Type", forKinds: ["wall"], values: { "architecture.wall_function": wallFunction, ...more } }) as unknown as BimElement;

const pane = { ...finish("glazing"), id: projectMaterialRecordId("project.pane"), entry: { type: "material", id: "project.pane", name: "Pane", color: "#aabbcc", category: "glazing", pattern: "glass" } } as unknown as BimElement;

/** Write records straight into the model: no command makes a recess yet. */
function put(m: Log, ...records: readonly BimElement[]): void {
  const draft = draftElements(m.head.elements);
  for (const el of records) draft[el.id] = el;
  const elements = freezeElements(draft);
  carryRevision(m.head.elements, elements, records.map((el) => el.id));
  m.head = { ...m.head, elements };
}
function wall(m: Log, id: string): Wall {
  const el = element(m.head, id);
  if (el.kind !== "wall") throw new Error(`${id} is not a wall`);
  return el;
}

/** Four joined walls on a printed plan, two of them running on past a corner so that the thicker pair runs through unless it is glass: w-1 has a door and a recess, w-2 takes its finish from the project, w-3 has a type. */
function room(): Log {
  const m = twoLevels("cuts-kept");
  const points = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 6000 }, { x: 0, y: 6000 }];
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points, closed: true, size: { thicknessMm: 200 } });
  m.ok({ type: "create_element", kind: "wall", elementId: "east", levelId: "L1", placement: { kind: "line", start: { x: 8000, y: 0 }, end: { x: 11000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } });
  m.ok({ type: "create_element", kind: "wall", elementId: "south", levelId: "L1", placement: { kind: "line", start: { x: 8000, y: -3000 }, end: { x: 8000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } });
  m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", mark: "D", hostId: "w-1", s: 4000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 }, crop: { min: { x: -2000, y: -2000 }, max: { x: 12000, y: 9000 } } });
  m.ok({ type: "create_sheet", sheetId: "s", number: "A-1", name: "Plan" });
  m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "plan", center: { x: 300, y: 250 } });
  m.ok({ type: "create_view", viewId: "cut", name: "Section", viewType: "section", props: { scale: 48, section: { start: { x: 2000, y: -1500 }, end: { x: 2000, y: 7500 }, direction: 1, depthMm: 9000 } }, crop: { min: { x: -500, y: -500 }, max: { x: 9500, y: 4000 } } });
  m.ok({ type: "place_viewport", viewportId: "vp-cut", sheetId: "s", viewId: "cut", center: { x: 600, y: 250 } });
  m.ok({ type: "set_routing_zone_rules", rules: [{ id: "concealed", label: "Concealed", severity: "warning", appliesTo: { domains: ["pipe"] }, allowedZones: ["wall_cavity"], citation: { source: "Test" } }] });
  put(m, finish("concrete"), wallType("EXTERIOR"),
    { ...wall(m, "w-1"), cuts: [recess("a", "left", 1500, 2500, 100)] },
    { ...wall(m, "w-2"), thickness: 250, cuts: [recess("b", "right", 1000, 2000, 80)], values: { "material.id": FINISH } },
    { ...wall(m, "south"), thickness: 250, values: { "material.id": FINISH } },
    { ...wall(m, "w-3"), cuts: [recess("c", "left", 1000, 2000, 80)], typeId: TYPE },
    // A pipe in w-2's recess: exposed while the recess is cut.
    { id: "water", version: 1, authoredRev: {}, kind: "mep_system", name: "Water", systemKind: "domestic_cold_water", domain: "pipe" } as unknown as BimElement,
    { id: "p", version: 1, authoredRev: {}, kind: "run_segment", domain: "pipe", systemId: "water", levelId: "L1", start: { x: 8060, y: 1100, z: 1000 }, end: { x: 8060, y: 1900, z: 1000 }, size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, links: {}, branches: [], flow: 0 } as unknown as BimElement);
  return m;
}

function answerOf(model: ModelState, id: string, elements: Elements): string {
  const el = elements[id as keyof Elements];
  if (!el) return "none";
  return canonicalJson({ solid: elementSolid({ ...model, elements }, el, 0), plan: lineJoinPlanGraphics(el, { elements, detail: "medium", scale: 50 } as Parameters<typeof lineJoinPlanGraphics>[1]) });
}

/** Bodies, plans and routing findings kept from one revision to the next: only what read a changed record is redone. */
class Kept {
  readonly answers = new Map<string, string>();
  readonly ledger = new FindingLedger();
  private readonly reads = new ReadIndex();
  private at: ModelState;
  constructor(model: ModelState) {
    this.at = model;
    this.ledger.open(model);
    for (const id of WALLS) this.ask(model, id);
  }
  private ask(model: ModelState, id: string): void {
    const { result, reads } = withElementReads(model.elements, (elements) => answerOf(model, id, elements));
    this.answers.set(id, result);
    this.reads.put(id, reads);
  }
  follow(model: ModelState): readonly string[] {
    const changes = changesBetween(this.at.elements, model.elements);
    const redone = [...this.reads.touchedBy(changes)];
    this.ledger.apply(model, changes.map((c) => c.id));
    for (const id of redone) this.ask(model, id);
    this.at = model;
    return redone;
  }
}

/** Copies of the records too, so nothing kept by the model or by a record is found. */
const copyOf = (elements: Elements): Elements => Object.fromEntries(Object.entries(elements).map(([id, el]) => [id, { ...el }])) as Elements;
/** Sorted and to six decimals: a carried takeoff can list and add the same amounts in another order. */
const totals = (elements: Elements) => takeoffTotals(elements).map((t) => [t.key, t.value.toFixed(6)].join(" ")).sort();
const routing = (ledger: FindingLedger) => ledger.findings().filter((f) => f.source.id === "concealed").map((f) => f.subjects);
const printed = (model: ModelState) => buildSheetSceneFor(model, "s", { projectName: "P" }).primitives;

function expectFresh(m: Log, kept: Kept): void {
  const fresh = { ...m.head, elements: copyOf(m.head.elements) };
  expect(kept.answers).toEqual(new Map(WALLS.map((id) => [id, answerOf(fresh, id, fresh.elements)])));
  expect(WALLS.map((id) => measuredValue(m.head.elements, id, "qto.volume"))).toEqual(WALLS.map((id) => measuredValue(fresh.elements, id, "qto.volume")));
  expect(totals(m.head.elements)).toEqual(totals(fresh.elements));
  expect(printed(m.head)).toEqual(printed(fresh));
  const opened = new FindingLedger();
  opened.open(fresh);
  expect(routing(kept.ledger)).toEqual(routing(opened));
}

function start(): { readonly m: Log; readonly kept: Kept } {
  const m = room();
  const kept = new Kept(m.head);
  expectFresh(m, kept);
  expect(routing(kept.ledger)).toEqual([["p"]]);
  return { m, kept };
}

const EDITS: readonly (readonly [string, readonly string[], (m: Log) => void])[] = [
  ["a recess gets deeper", ["w-1"], (m) => put(m, { ...wall(m, "w-1"), cuts: [recess("a", "left", 1500, 2500, 150)] })],
  ["a recess goes", ["w-1"], (m) => { const { cuts: _cuts, ...whole } = wall(m, "w-1"); put(m, whole); }],
  ["a neighbour moves the wall's end", ["w-1", "w-3", "w-4"], (m) => void m.ok({ type: "move_wall", wallId: "w-4", delta: { x: -500, y: 0 } })],
  ["the wall gets thicker", ["w-1", "w-2", "w-4"], (m) => put(m, { ...wall(m, "w-1"), thickness: 300 })],
  ["a neighbour gets thicker", ["w-1", "w-3", "w-4"], (m) => put(m, { ...wall(m, "w-4"), thickness: 300 })],
  ["a neighbour takes a type of glass", ["w-4"], (m) => put(m, wallType("EXTERIOR", { "material.id": "project.pane" }), pane, { ...wall(m, "w-4"), typeId: TYPE })],
  ["the project's finish turns to glass, so the recess is no longer cut and the wall it crosses runs through", ["w-2", "w-1"], (m) => put(m, finish("glazing"))],
  ["the type turns to a curtain wall, so the recess is no longer cut", ["w-3"], (m) => put(m, wallType("CURTAIN"))],
];

it.each(EDITS)("is worked out again when %s", (_, redone, edit) => {
  const { m, kept } = start();
  const before = new Map(kept.answers);
  edit(m);
  expect(kept.follow(m.head)).toEqual(expect.arrayContaining([...redone]));
  for (const id of redone) expect(kept.answers.get(id)).not.toBe(before.get(id));
  expectFresh(m, kept);
});

it("keeps two edits made from the same revision apart, whichever is read first", () => {
  const thicker = (id: string) => (m: Log) => put(m, { ...wall(m, id), thickness: 300 });
  const pairs = [[thicker("w-4"), thicker("w-2")], [EDITS[2]![2], (m: Log) => put(m, wallType("CURTAIN"))], [(m: Log) => put(m, finish("glazing")), thicker("w-3")]] as const;
  for (const [one, other] of pairs) for (const readFirst of [true, false]) {
    const { m, kept } = start();
    const from = m.head;
    const heads = [one, other].map((edit) => {
      m.head = from;
      edit(m);
      if (readFirst) { kept.follow(m.head); expectFresh(m, kept); }
      return m.head;
    });
    for (const head of [...heads, from, ...heads.reverse()]) {
      m.head = head;
      kept.follow(head);
      expectFresh(m, kept);
    }
  }
});

it("matches fresh answers after every one of 80 random edits, going back and on from there included", () => {
  const { m, kept } = start();
  let seed = 5;
  const pick = (n: number) => Math.floor((seed = (seed * 48271) % 2147483647) / 16) % n;
  const face = () => (pick(2) ? "left" : "right");
  let took = 0;
  const heads: ModelState[] = [];
  for (let step = 0; step < 80; step++) {
    const id = `w-${pick(4) + 1}`;
    const by = (pick(9) - 4) * 100;
    const before = m.head;
    heads.push(before);
    const edits: readonly (() => void)[] = [
      () => put(m, { ...wall(m, id), cuts: Array.from({ length: pick(4) }, (_, i) => { const from = pick(50) * 100; return recess(`r${i}`, face(), from, from + 300 + pick(20) * 100, 20 + pick(16) * 10); }) }),
      () => put(m, { ...wall(m, id), cuts: [recess("r", face(), 0, 700 + pick(10) * 100, 60)] }),
      () => put(m, { ...wall(m, id), thickness: [120, 200, 300][pick(3)] ?? 200 }),
      () => put(m, finish(pick(2) ? "glazing" : "concrete")),
      () => put(m, wallType(pick(2) ? "CURTAIN" : "EXTERIOR", pick(2) ? { "join.priority": pick(2) ? 1 : 900 } : {})),
      () => { const { typeId: _type, ...plain } = wall(m, id); put(m, pick(2) ? { ...plain, typeId: TYPE } : plain); },
      // Undo a few edits, then go on from there: two revisions made from one.
      () => { m.head = heads[Math.max(0, heads.length - 1 - pick(4))] ?? m.head; },
      () => void m.submit({ type: "move_wall", wallId: id, delta: id === "w-1" || id === "w-3" ? { x: 0, y: by } : { x: by, y: 0 } }),
      () => void m.submit({ type: "move_element", id: "d", delta: { x: by, y: 0 } }),
    ];
    edits[pick(edits.length)]?.();
    if (m.head === before) continue;
    took++;
    kept.follow(m.head);
    expectFresh(m, kept);
    if (pick(5) === 0) {
      // Back to the model before, as a preview that is dropped does, and forward again.
      const after = m.head;
      kept.follow(before);
      expectFresh(Object.assign(Object.create(Log.prototype) as Log, { head: before }), kept);
      kept.follow(after);
    }
  }
  expect(took).toBeGreaterThan(50);
});
