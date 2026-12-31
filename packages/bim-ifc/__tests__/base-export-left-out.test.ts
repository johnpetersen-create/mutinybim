/**
 * @jest-environment node
 *
 * Writing an import back onto its file when landing left some of the file's objects out. The mark of what those were
 * joined to is renewed now. A model imported before that has the mark it was planned with, and still writes back.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { keptQuantitiesHold, withoutDropped, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { exportIfcOntoBase, IfcBaseRefusal } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostModel } from "./i9-fixtures";
import { importInto, run } from "./record-fixtures";
import { takeoffChain } from "./takeoff-chain";

beforeAll(() => installFirstPartyAddOns());

const text = takeoffChain(3, { alone: 2, walls: 2 }).text();
const markOf = (el: BimElement | undefined) => (el && "provenance" in el ? el.provenance?.ifcSetsOf : undefined);
const back = (model: ModelState, keepOriginal = false) => exportIfcOntoBase({ model, base: bytesOfText(text), ...(keepOriginal ? { keepOriginal } : {}) });
const whyRefused = (model: ModelState, keepOriginal: boolean): string[] => {
  try {
    back(model, keepOriginal);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return err.objects.map((o) => o.why);
    throw err;
  }
  return [];
};
const withoutRecord = (model: ModelState): ModelState => ({ ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([, el]) => String(el.kind) !== "ifc_import")) });

type Reads = (landed: ModelState) => ModelState;
const asLanded: Reads = (m) => m;
const now = (reads = asLanded) => importInto(hostModel(), text, "v1", undefined, {}, reads);
/** The same import as landing left it before marks were renewed: each record has the mark it was planned with. */
const older = (reads = asLanded) => {
  const planned = new Map(now().plan.records.map((r) => [r.id, markOf(r)]));
  return importInto(hostModel(), text, "v1", undefined, {}, (m) => reads({ ...m, elements: Object.fromEntries(Object.entries(m.elements).map(([id, el]) => {
    const mark = planned.get(el.id);
    return [id, mark && "provenance" in el && el.provenance ? { ...el, provenance: { ...el.provenance, ifcSetsOf: mark } } as BimElement : el];
  })) }));
};
/** The property sets several objects use, stored on each of them, as a version that read fewer of the objects did. */
const storedOnEach: Reads = (m) => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).map(([id, el]) => {
  if (!("provenance" in el) || !el.provenance?.ifcSets) return [id, el];
  const ifcSets = el.provenance.ifcSets.map((entry) => {
    const shared = "shared" in entry ? m.elements[entry.shared] : undefined;
    return shared && "set" in shared ? shared.set : entry;
  });
  return [id, { ...el, provenance: { ...el.provenance, ifcSets } } as BimElement];
})) });
const neighbours = (made: ReturnType<typeof now>) => {
  const planned = new Map(made.plan.records.map((r) => [r.id, r]));
  return Object.values(made.model.elements).filter((el) => {
    const was = planned.get(el.id);
    return el.kind === "run_segment" && was?.kind === "run_segment" && was.branches.length > el.branches.length && markOf(was) !== undefined;
  });
};

it("leaves the quantities of an untouched neighbour current", () => {
  const made = now();
  const near = neighbours(made);
  expect(near.length).toBeGreaterThan(0);
  for (const el of near) expect(keptQuantitiesHold(el, made.model.elements)).toBe(true);
  const old = older();
  for (const el of neighbours(old)) expect(keptQuantitiesHold(el, old.model.elements)).toBe(false);
});

describe.each([["this version", now], ["a version before marks were renewed", older]])("a model imported by %s", (_, make) => {
  it("comes back byte for byte, with and without its record", () => {
    const { model } = make();
    for (const m of [model, withoutRecord(model)]) {
      const out = back(m);
      expect(textOfBytes(out.bytes)).toBe(text);
      expect(out.report.missing).toEqual([]);
    }
  });

  it("comes back byte for byte when its property sets were stored on each object, and stops when one was edited", () => {
    const { model } = make(storedOnEach);
    const [near] = neighbours(make(storedOnEach));
    if (near?.kind !== "run_segment") throw new Error("no neighbour");
    const sets = near.provenance?.ifcSets ?? [];
    expect(sets.length).toBeGreaterThan(0);
    expect(sets.some((entry) => "shared" in entry)).toBe(false);
    const edited = { ...model, elements: { ...model.elements, [near.id]: { ...near, provenance: { ...near.provenance, ifcSets: sets.map((entry) => ({ ...entry, name: "Mine" })) } } as BimElement } };
    for (const m of [model, withoutRecord(model)]) expect(textOfBytes(back(m).bytes)).toBe(text);
    for (const m of [edited, withoutRecord(edited)]) for (const keep of [false, true]) expect(whyRefused(m, keep).length).toBeGreaterThan(0);
  });

  it("comes back byte for byte after its level was renamed", () => {
    const { model } = make();
    const level = Object.values(model.elements).find((el) => el.kind === "level");
    if (!level) throw new Error("no level");
    const renamed = run(model, { type: "update_level", levelId: level.id, name: "Ground" } as Command);
    expect(textOfBytes(back(renamed).bytes)).toBe(text);
  });

  it("is still refused when somebody edited such a neighbour", () => {
    const { model } = make();
    const near = neighbours(make())[0];
    if (near?.kind !== "run_segment") throw new Error("no neighbour");
    const edited = { ...model, elements: { ...model.elements, [near.id]: { ...near, size: { shape: "rect", width: 500, height: 200 } } as BimElement } };
    for (const m of [edited, withoutRecord(edited)]) for (const keep of [false, true]) expect(whyRefused(m, keep)).toEqual([expect.stringContaining("size")]);
  });
});

/** What says how big an object is and where: a renewed mark may never fit one where this differs from the plan. */
const shape = (el: BimElement): unknown => {
  if (el.kind === "run_segment") return [el.start, el.end, el.size];
  if (el.kind === "run_fitting") return [el.position, el.angleDeg, el.ports.map((p) => [p.position, p.direction, p.size])];
  const { provenance: _from, version: _v, authoredRev: _rev, ...rest } = el as BimElement & { provenance?: unknown };
  return rest;
};

it("renews no mark of an object whose shape changed, whatever is left out", () => {
  const t = takeoffChain(6, { alone: 2 });
  for (let i = 0; i < 4; i++) {
    const w = t.wall("Level 1", `Wall ${i}`, [0, -3000 - i * 2000], 6000, 200, 3000);
    t.door("Level 1", w, [0, -3000 - i * 2000], 2000, 900, 2100, `D-${i}`);
    t.pset("Pset_WallCommon", [w], { Reference: `W${i}` });
  }
  const { plan } = importInto(hostModel(), t.text());
  const records = plan.records;
  const planned = new Map(records.map((r) => [r.id, r]));
  const fits = (el: BimElement, all: readonly BimElement[]) => keptQuantitiesHold(el, Object.fromEntries(all.map((e) => [e.id, e])));
  const could = records.filter((r) => ["run_segment", "run_fitting", "wall", "opening"].includes(r.kind));
  // The same choices every time.
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let renewed = 0;
  let moved = 0;
  let doorless = 0;
  for (let round = 0; round < 400; round++) {
    const share = next();
    // Set aside in two rounds, as landing does when a second refusal shows only after the first.
    const first = new Set(could.filter(() => next() < share / 2).map((r) => r.id));
    const once = withoutDropped(records, first);
    const kept = withoutDropped(once, new Set(once.filter((r) => could.some((c) => c.id === r.id) && next() < share / 2).map((r) => r.id)));
    for (const el of kept) {
      const was = planned.get(el.id);
      if (!was || !could.includes(was)) continue;
      const same = JSON.stringify(shape(el)) === JSON.stringify(shape(was));
      const holes = (all: readonly BimElement[]) => all.filter((o) => o.kind === "opening" && o.hostId === el.id).length;
      const whole = same && holes(kept) === holes(records);
      const now = fits(el, kept);
      // It fits just where it did in the plan and nothing about the object changed but its joints.
      expect({ id: el.id, fits: now }).toEqual({ id: el.id, fits: whole && fits(was, records) });
      if (now && markOf(el) !== markOf(was)) renewed++;
      if (!same) moved++;
      if (same && !whole) doorless++;
    }
  }
  for (const seen of [renewed, moved, doorless]) expect(seen).toBeGreaterThan(50);
});
