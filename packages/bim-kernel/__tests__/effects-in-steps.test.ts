/** @jest-environment node */
/**
 * Reading a model's links a little at a time while people walk: nothing says
 * one thing and then another, what a person stands by comes first, and it ends
 * up the same as reading all of it at once.
 */
import {
  sentNode,
  asElementId, draftElements, EFFECT_SOURCE_POINT, EffectIndex, EffectRun, exampleFoldingLeaves, freezeElements, UsableIndex,
  type BimElement, type EffectNode, type EffectSourceRow, type EffectUse, type ModelState,
} from "../src";
import { activePackSet, contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";
import { twoLevels } from "./a13a-fixtures";

type Elements = ModelState["elements"];
type Changes = Readonly<Record<string, BimElement | null>>;

const text = (el: BimElement, key: string) => { const value = el.kind === "part" ? el.values[key] : undefined; return typeof value === "string" ? value : ""; };
const supply = (id: string, node: string): EffectUse => ({ elementId: asElementId(id), node, as: "supply", without: "Nothing here" });
const control = (id: string, node: string): EffectUse => ({ elementId: asElementId(id), node, as: "control" });
const handle = (id: string, node: string) => ({ elementId: asElementId(id), node, name: node });

/** Links feed what is on them, and one of a group turns the others on and off. */
const wires: EffectSourceRow = {
  id: "steps.wires", label: "Wires", kinds: ["service_link", "part"], along: "links",
  read(el) {
    if (el.kind !== "service_link") return text(el, "steps.group") ? { groups: [text(el, "steps.group")] } : null;
    const from = el.source.elementId;
    return {
      nodes: [{ id: `out:${from}`, name: from, from: [`in:${from}`] }, { id: `way:${el.id}`, name: el.id, from: [`out:${from}`] }, ...el.members.map(({ elementId }): EffectNode => ({ id: `in:${elementId}`, name: elementId, from: [`way:${el.id}`], rule: "any" }))],
      uses: el.members.map(({ elementId }) => supply(elementId, `in:${elementId}`)),
      handles: [handle(from, `out:${from}`), handle(from, `way:${el.id}`)],
    };
  },
  readGroup(group, [first, ...rest]) {
    if (!first || rest.length === 0) return null;
    return { nodes: [{ id: `switch:${group}`, name: group }], uses: rest.map(({ id }) => control(id, `switch:${group}`)), handles: [handle(first.id, `switch:${group}`)] };
  },
};
/** Parts that call for others, by a name anyone in the model may have. */
const calls: EffectSourceRow = {
  id: "steps.calls", label: "Calls", kinds: ["part"],
  read(el) {
    const to = text(el, "steps.calls");
    return to ? { nodes: [{ id: `call:${el.id}`, name: el.id, startsOff: true }, { id: `run:${to}`, name: to, from: [`call:${el.id}`], rule: "any" }], uses: [control(to, `run:${to}`)], handles: [handle(el.id, `call:${el.id}`)] } : null;
  },
};
const PACKS = PackSet.create([definePack({ id: "steps", name: "Steps (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(EFFECT_SOURCE_POINT, [wires, calls])])]);

const { positions: _p, interactions: _i, ...still } = exampleFoldingLeaves();
const start = (() => {
  const m = twoLevels("steps");
  m.ok({ type: "place_part", partId: "plain", typeId: "plain-type", partType: still, levelId: "L1", position: { x: 0, y: 0 } });
  return m.head.elements;
})();
const part = (id: string, values: Readonly<Record<string, string>> = {}): BimElement => ({ ...start[asElementId("plain")], id: asElementId(id), values }) as BimElement;
const link = (id: string, source: string, members: readonly string[]): BimElement => ({
  id: asElementId(id), kind: "service_link", version: 1, role: "branch", source: { elementId: asElementId(source), positions: [] }, members: [...new Set(members)].map((of) => ({ elementId: asElementId(of) })),
}) as unknown as BimElement;

function edited(elements: Elements, changes: Changes): Elements {
  const next = draftElements(elements);
  for (const [id, el] of Object.entries(changes)) {
    if (el) next[asElementId(id)] = el;
    else delete next[asElementId(id)];
  }
  return freezeElements(next);
}

function numbers(seed: number) {
  let at = seed;
  return (n: number) => { at = (at * 1103515245 + 12345) % 2147483648; return Math.floor(at / 65536) % n; };
}

const PARTS = 24;
const LINKS = 16;
function randomPart(pick: (n: number) => number, id: string): BimElement {
  const other = () => `p${pick(PARTS)}`;
  return part(id, { ...(pick(3) ? {} : { "steps.group": `g${pick(5)}` }), ...(pick(6) ? {} : { "steps.calls": other() }), ...(pick(6) ? {} : { "use.follows": other() }) });
}
const randomLink = (pick: (n: number) => number, id: string) => link(id, `p${pick(PARTS)}`, Array.from({ length: 1 + pick(4) }, () => `p${pick(PARTS)}`));

/** What a walk says of every part, with some things turned off. */
function answers(run: EffectRun, ids: readonly string[]) {
  return new Map(ids.map((id) => [id, JSON.stringify([run.isRunning(id), run.without(id)])]));
}

interface Reader { readonly uses: UsableIndex; readonly index: EffectIndex; readonly run: EffectRun }
function reader(off: readonly string[]): Reader {
  const [uses, index] = [new UsableIndex(), new EffectIndex()];
  const run = new EffectRun(index.graph);
  for (const node of off) run.put(node, false);
  return { uses, index, run };
}
function step({ index, run }: Reader, more: () => boolean = () => false): void {
  const edit = index.step(more);
  if (edit) run.follow(edit);
}
function whole(elements: Elements, off: readonly string[]): Reader {
  const all = reader(off);
  all.uses.read(elements);
  const edit = all.index.read(elements, all.uses);
  if (edit) all.run.follow(edit);
  return all;
}

const ids = Array.from({ length: PARTS }, (_, i) => `p${i}`);
const AS_TODAY = JSON.stringify([null, null]);

describe("reading the links of a model a little at a time", () => {
  it.each(Array.from({ length: 25 }, (_, i) => i + 1))("never says one thing and then another, with edits on the way (%i)", (seed) => {
    withPackSet(PACKS, () => {
      const pick = numbers(seed * 7919);
      const first: Record<string, BimElement> = {};
      for (const id of ids) first[id] = randomPart(pick, id);
      for (let i = 0; i < LINKS; i++) first[`l${i}`] = randomLink(pick, `l${i}`);
      let elements = edited(start, first);
      const off = ids.flatMap((id) => (pick(4) ? [] : [`out:${id}`])).concat(Array.from({ length: LINKS }, (_, i) => `way:l${i}`).filter(() => !pick(4)), pick(2) ? ["switch:g1"] : []);
      const now = reader(off);
      now.uses.read(elements);
      now.index.change(elements, now.uses);
      // What reading each revision at once says. The answers may be those of an earlier one, and never go back.
      const said = [answers(whole(elements, off).run, ids)];
      let at = 0;
      let edits = seed % 5;
      const seen = new Set<string>();
      for (let steps = 0; now.index.reading; steps++) {
        expect(steps).toBeLessThan(5000);
        if (pick(12) === 0) now.index.near([`p${pick(PARTS)}`]);
        if (edits > 0 && pick(40) === 0) {
          edits--;
          const changes: Record<string, BimElement | null> = {};
          for (let n = 1 + pick(3); n > 0; n--) {
            if (pick(2)) { const id = `l${pick(LINKS + 4)}`; changes[id] = pick(4) ? randomLink(pick, id) : null; }
            else { const id = `p${pick(PARTS)}`; changes[id] = pick(5) ? randomPart(pick, id) : null; }
          }
          elements = edited(elements, changes);
          now.uses.read(elements);
          now.index.change(elements, now.uses);
          const all = whole(elements, off);
          said.push(answers(all.run, ids));
        }
        const before = now.index.asked;
        step(now);
        expect(now.index.asked - before).toBeLessThanOrEqual(1);
        const says = answers(now.run, ids);
        const known = ids.filter((id) => now.index.graph.answers(id));
        for (const id of ids) if (!known.includes(id)) expect([id, says.get(id)]).toEqual([id, AS_TODAY]);
        for (const id of seen) expect(known).toContain(id);
        for (const id of known) seen.add(id);
        const agrees = (k: number) => known.every((id) => says.get(id) === said[k]?.get(id));
        while (at < said.length && !agrees(at)) at++;
        expect(at).toBeLessThan(said.length);
      }
      const all = whole(elements, off);
      expect(answers(now.run, ids)).toEqual(answers(all.run, ids));
      expect(ids.map((id) => [id, now.uses.usesOf(id)])).toEqual(ids.map((id) => [id, all.uses.usesOf(id)]));
      expect([...now.run.stopped()].sort()).toEqual([...all.run.stopped()].sort());
      expect([now.index.graph.loops, now.index.graph.unstated]).toEqual([all.index.graph.loops, all.index.graph.unstated]);
    });
  });

  const board = (n: number): Record<string, BimElement> => ({
    [`b${n}`]: part(`b${n}`), [`feed${n}`]: link(`feed${n}`, "main", [`b${n}`]),
    ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`lamp${n}-${i}`, part(`lamp${n}-${i}`)])), [`way${n}`]: link(`way${n}`, `b${n}`, Array.from({ length: 5 }, (_, i) => `lamp${n}-${i}`)),
  });

  it("answers what a person stands by before the rest, with what it turns on and off", () => {
    withPackSet(PACKS, () => {
      const many: Record<string, BimElement> = { main: part("main") };
      for (let n = 0; n < 300; n++) Object.assign(many, board(n));
      const elements = edited(start, many);
      const now = reader(["way:way250"]);
      now.uses.read(elements);
      now.index.change(elements, now.uses);
      const told: string[][] = [];
      now.run.onChange((changed) => told.push([...changed].sort()));
      now.index.near(["b250"]);
      while (now.index.reading && now.uses.usesOf("b250").length === 0) step(now);
      expect(Object.keys(many).filter((id) => now.index.graph.answers(id)).sort()).toEqual(["b250", "lamp250-0", "lamp250-1", "lamp250-2", "lamp250-3", "lamp250-4", "main"]);
      expect(now.uses.usesOf("b250").map((use) => use.works?.node).sort()).toEqual(["out:b250", "way:way250"]);
      // Two handles with no number: told apart, and the same for whoever has other names for the nodes.
      expect(now.uses.usesOf("b250").map((use) => use.id)).toEqual(now.uses.usesOf("b250").map((use) => `way:main:${sentNode(use.works?.node ?? "").slice(-8)}`));
      expect([now.run.without("lamp250-0"), now.run.isRunning("lamp7-0")]).toEqual(["Nothing here", null]);
      expect(told.flat()).toEqual(expect.arrayContaining(["lamp250-0", "lamp250-4"]));
      expect([...now.index.takeLinked()]).toEqual(["b250"]);
    });
  });

  it.each(Array.from({ length: 24 }, (_, i) => i))("looks further up when an edit puts something on a board nobody has read, %i answers in", (into) => {
    withPackSet(PACKS, () => {
      const many: Record<string, BimElement> = { main: part("main"), late: part("late") };
      for (let n = 0; n < 40; n++) Object.assign(many, board(n));
      // Fed twice, and the feed that is read first is off.
      Object.assign(many, { "late-a": link("late-a", "main", ["late"]), "late-b": link("late-b", "main", ["late"]) });
      for (const n of [1, 2, 3, 4]) many[`also${n}`] = link(`also${n}`, `b${n}`, ["lamp0-0"]);
      let elements = edited(start, many);
      const now = reader(["way:late-a"]);
      now.uses.read(elements);
      now.index.change(elements, now.uses);
      const seen = new Set<string | null>();
      const go = () => { step(now); seen.add(now.run.without("lamp0-0")); };
      // What may bear on any element is asked first: every record, but the links only of rows that don't read along them.
      const records = activePackSet().items(EFFECT_SOURCE_POINT).flatMap((row) => Object.values(elements).filter((el) => (el.kind !== "service_link" || !row.along) && row.kinds.includes(el.kind))).length;
      now.index.near(["lamp0-0"]);
      // Up to the first link it is on, and a little on from there.
      while (now.index.asked <= records) go();
      for (let i = 0; i < into; i++) go();
      elements = edited(elements, { way0: null, also1: null, also2: null, also3: null, also4: null, added: link("added", "late", ["lamp0-0"]) });
      now.uses.read(elements);
      now.index.change(elements, now.uses);
      while (now.index.reading) go();
      expect([[...seen], now.run.isRunning("lamp0-0")]).toEqual([[null], true]);
    });
  });

  it("changes everything one edit touched together", () => {
    withPackSet(PACKS, () => {
      let elements = edited(start, { main: part("main"), ...board(0), ...board(1) });
      const now = whole(elements, ["way:feed1"]);
      expect([now.run.without("lamp0-0"), now.run.without("lamp1-0")]).toEqual([null, "Nothing here"]);
      // Lamp 0-0 goes on the board that is off and on one of its own, both in one edit.
      elements = edited(elements, { way0: null, way1: link("way1", "b1", ["lamp0-0", "lamp1-0"]), own: link("own", "main", ["lamp0-0"]) });
      now.uses.read(elements);
      now.index.change(elements, now.uses);
      const seen = new Set<string | null>();
      while (now.index.reading) { step(now); seen.add(now.run.without("lamp0-0")); }
      expect([...seen]).toEqual([null]);
      expect(now.run.because("lamp0-0")).toEqual([]);
      expect(now.run.isRunning("lamp0-1")).toBeNull();
    });
  });

  it.each([0, 7, 5000])("goes from one model to the next, whose records have the same ids and are something else (%i answers in)", (steps) => {
    withPackSet(PACKS, () => {
      const pick = numbers(4242 + steps);
      const model = (swap: boolean) => edited(start, Object.fromEntries([
        ...ids.map((id) => [id, randomPart(pick, id)] as const),
        ...Array.from({ length: LINKS }, (_, i) => [`l${i}`, randomLink(pick, `l${i}`)] as const),
        // A link in one is a part in the other.
        swap ? ["p1", randomLink(pick, "p1")] : ["l1", randomPart(pick, "l1")],
      ]));
      const [one, two] = [model(false), model(true)];
      const now = reader([]);
      now.uses.read(one);
      now.index.change(one, now.uses);
      for (let i = 0; i < steps && now.index.reading; i++) step(now);
      now.uses.read(two);
      now.index.change(two, now.uses);
      step(now, () => true);
      const fresh = whole(two, []);
      expect(answers(now.run, ids)).toEqual(answers(fresh.run, ids));
      expect(ids.map((id) => now.uses.usesOf(id).map((use) => use.id))).toEqual(ids.map((id) => fresh.uses.usesOf(id).map((use) => use.id)));
      expect(now.index.graph.unstated).toEqual(fresh.index.graph.unstated);
    });
  });

  it("goes on from where it was when an add-on comes or goes on the way", () => {
    const { elements } = { elements: edited(start, { main: part("main"), ...board(0), ...board(1) }) };
    const now = reader([]);
    withPackSet(PACKS, () => { now.uses.read(elements); now.index.change(elements, now.uses); for (let i = 0; i < 10; i++) step(now); });
    withPackSet(PackSet.create([]), () => { now.uses.read(elements); now.index.change(elements, now.uses); step(now, () => true); });
    expect([[...now.index.graph.elements()], now.uses.usesOf("b0")]).toEqual([[], []]);
    withPackSet(PACKS, () => { now.uses.read(elements); now.index.change(elements, now.uses); step(now, () => true); });
    expect([now.run.isRunning("lamp1-3"), now.uses.usesOf("b0").length]).toEqual([true, 2]);
  });
});
