/**
 * @jest-environment node
 *
 * Random models written back onto the file they came from, with the import's record and without. Whatever was edited
 * is refused, is in the new file, or is named in the report: the new file is imported again and compared with the
 * edited model. A record that can't be gone by never lets anything through that stops without one.
 * `BASE_RECORD_MODELS` and `BASE_RECORD_SEED` run more of them, or others.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { landImport, planIfcImport, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, exportIfcOntoBase, readIfcSource, readStep, rootedEntities, type BasePlacement } from "../src";
import { StepPatchError, bytesOfText, textOfBytes } from "../src/step-patch";
import { LINK, scene } from "./base-fixtures";
import { hostModel } from "./i9-fixtures";
import { all, coloured, importInto, run } from "./record-fixtures";

beforeAll(() => installFirstPartyAddOns());

type Rec = Record<string, unknown> & { readonly id: string; readonly kind: string };
const rec = (el: BimElement): Rec => el as unknown as Rec;
const as = (el: object): BimElement => el as unknown as BimElement;
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
const cmd = (c: object): Command => c as Command;
function patched(m: ModelState, id: string, fields: object): ModelState {
  if (!m.elements[id]) throw new Error(`no ${id}`);
  return { ...m, elements: { ...m.elements, [id]: as({ ...m.elements[id], ...fields }) } };
}
const adding = (m: ModelState, el: object): ModelState => ({ ...m, elements: { ...m.elements, [String(obj(el).id)]: as(el) } });
const without = (m: ModelState, ids: readonly string[]): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id]) => !ids.includes(id))) });
const isRecord = (el: BimElement): boolean => String(el.kind) === "ifc_import";

/** The same numbers for the same seed (mulberry32). */
function dice(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, whole: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)), pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T };
}
type Dice = ReturnType<typeof dice>;

const own = (m: ModelState, ...kinds: string[]): Rec[] => Object.values(m.elements).filter((el) => el.id.startsWith("imp.") && !isRecord(el) && (kinds.length === 0 || kinds.includes(el.kind))).map(rec);
const ofKind = (m: ModelState, kind: string): Rec[] => Object.values(m.elements).filter((el) => el.kind === kind).map(rec);
const grid = (id: string, label: string, x: number) => ({ id, kind: "grid", version: 0, authoredRev: {}, label, start: { x, y: 0 }, end: { x, y: 9000 } });

const OTHER_LAYER = "use another material in a layer set";
/** The model's own material whose name the file asks for and nothing uses. */
const BLOCK_TWO = "etype:material:PROJECT.BLOCK_2";
/** Edits, each giving the model as it was when there is nothing to do it to. A command the model refuses is no edit. */
const EDITS: Readonly<Record<string, (m: ModelState, d: Dice, n: number) => ModelState>> = {
  move: (m, d) => run(m, cmd({ type: "move_elements", ids: [d.pick(own(m, "wall", "component")).id], delta: { x: d.whole(-900, 900), y: d.whole(-900, 900) } })),
  "move there and back": (m, d) => {
    const { id } = d.pick(own(m, "wall", "component"));
    const by = { x: d.whole(1, 900) + 0.3337, y: d.whole(1, 900) };
    return run(m, cmd({ type: "move_elements", ids: [id], delta: by }), cmd({ type: "move_elements", ids: [id], delta: { x: -by.x, y: -by.y } }));
  },
  slide: (m, d) => { const o = d.pick(own(m, "opening")); return patched(m, o.id, { offset: Number(o.offset) + d.whole(1, 200) }); },
  "delete an object": (m, d) => run(m, cmd({ type: "delete_elements", ids: [d.pick(own(m, "wall", "component", "opening")).id] })),
  "change a value": (m, d) => { const el = d.pick(own(m, "wall", "component", "opening")); return patched(m, el.id, { values: { ...obj(el.values), extra: d.whole(1, 9) } }); },
  "change a size": (m, d) => { const el = d.pick(own(m, "wall", "opening")); return patched(m, el.id, { height: Number(el.height) + 50 }); },
  "change a type": (m, d) => { const el = d.pick(own(m, "part_type")); return patched(m, el.id, { definition: { ...obj(el.definition), description: "Mine" } }); },
  "drop a property set": (m, d) => { const el = d.pick(own(m, "wall")); return patched(m, el.id, { provenance: { ...obj(el.provenance), ifcSets: [] } }); },
  recolour: (m, d) => { const el = d.pick(ofKind(m, "service_catalog").slice(0, 2)); return patched(m, el.id, { entry: { ...obj(el.entry), color: `#0000${d.whole(10, 99)}` } }); },
  "recolour there and back": (m, d) => { const el = d.pick(ofKind(m, "service_catalog")); return patched(patched(m, el.id, { entry: { ...obj(el.entry), color: "#000001" } }), el.id, { entry: el.entry }); },
  [OTHER_LAYER]: (m, d) => {
    const sets = ofKind(m, "service_catalog").filter((el) => Array.isArray(obj(el.entry).layers));
    const materials = ofKind(m, "service_catalog").filter((el) => obj(el.entry).type === "material");
    if (sets.length === 0 || materials.length === 0) return m;
    const [set, two] = [d.pick(sets), m.elements[BLOCK_TWO]];
    const other = two && d.chance(0.7) ? rec(two) : d.pick(materials);
    const [first, ...rest] = obj(set.entry).layers as object[];
    const used = patched(m, set.id, { entry: { ...obj(set.entry), layers: [{ ...first, materialId: obj(other.entry).id }, ...rest] } });
    return d.chance(0.5) ? patched(used, other.id, { entry: { ...obj(other.entry), color: `#00${d.whole(1000, 9999)}` } }) : used;
  },
  "delete a material": (m, d) => without(m, [d.pick(ofKind(m, "service_catalog").slice(0, 2)).id]),
  "add a material": (m, _d, n) => run(m, cmd({ type: "save_catalog_entry", entry: { type: "material", id: `project.mine_${n}`, name: `Mine ${n}`, color: "#a0a0a0" } })),
  "rename a level": (m, d, n) => run(m, cmd({ type: "update_level", levelId: d.pick(ofKind(m, "level")).id, name: `Floor ${n}` })),
  "swap two level names": (m) => {
    const [a, b] = ofKind(m, "level");
    return a && b ? run(m, cmd({ type: "update_level", levelId: a.id, name: "aside" }), cmd({ type: "update_level", levelId: b.id, name: a.name }), cmd({ type: "update_level", levelId: a.id, name: b.name })) : m;
  },
  "raise a level": (m, d) => { const l = d.pick(ofKind(m, "level")); return run(m, cmd({ type: "update_level", levelId: l.id, elevationMm: Number(l.elevationMm) + d.pick([-300, 1, 30, 400]) })); },
  "raise a level and put it back": (m, d) => { const l = d.pick(ofKind(m, "level")); return run(m, ...[Number(l.elevationMm) + 7000, l.elevationMm].map((elevationMm) => cmd({ type: "update_level", levelId: l.id, elevationMm }))); },
  "swap two level heights": (m) => { const [a, b] = ofKind(m, "level"); return a && b ? patched(patched(m, a.id, { elevationMm: b.elevationMm }), b.id, { elevationMm: a.elevationMm }) : m; },
  "add a level": (m, d, n) => run(m, cmd({ type: "create_level", levelId: `new-${n}`, name: d.pick([`Added ${n}`, "Level 1", "Level 2"]), elevationMm: d.pick([9000, 3480, 20]) })),
  "delete a level": (m, d) => run(m, cmd({ type: "delete_elements", ids: [d.pick(ofKind(m, "level")).id] })),
  "another phase": (m, d) => patched(m, d.pick(own(m, "wall", "component")).id, { phaseCreated: d.pick(["phase-new", "phase-existing", undefined]) }),
  demolish: (m, d) => patched(m, d.pick(own(m, "wall", "component")).id, { phaseDemolished: "phase-new" }),
  "another group": (m, d) => patched(m, d.pick(own(m, "wall", "component")).id, { groupId: d.pick(["grp-new", "grp-east", undefined]) }),
  "add a phase": (m, _d, n) => run(m, cmd({ type: "create_phase", phaseId: `p-${n}`, name: `Phase ${n}` })),
  "rename a phase": (m, _d, n) => patched(m, "later", { entry: { ...obj(rec(m.elements.later as BimElement).entry), name: `Renamed ${n}` } }),
  "add a grid line": (m, _d, n) => adding(m, grid(`g-${n}`, `G${n}`, n * 100)),
  "move a grid line": (m, d) => patched(m, "ga", { end: { x: d.whole(1, 99), y: 9000 } }),
  "true north": (m, d) => run(m, cmd({ type: "set_true_north", angleDeg: d.whole(1, 80) })),
  "draw a wall": (m, _d, n) => { const w = own(m, "wall")[0]; return w ? adding(m, { ...w, id: `wall-${n}`, provenance: undefined }) : m; },
  "add a view": (m, _d, n) => run(m, cmd({ type: "create_view", viewId: `v-${n}`, name: `Plan ${n}`, viewType: "floor_plan", props: { level: String(ofKind(m, "level")[0]?.id) } })),
  lock: (m, d) => patched(m, d.pick(own(m, "wall")).id, { locked: { state: "locked", reason: "Agreed" } }),
};

/** What a model starts with, before the import. */
function hostOf(d: Dice): ModelState {
  let m = d.pick([hostModel(), hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3500 }]), hostModel([{ id: "A", name: "Ground", elevationMm: 0 }, { id: "B", name: "First", elevationMm: 3490 }, { id: "R", name: "Roof", elevationMm: 9000 }])]);
  if (d.chance(0.3)) m = run(m, cmd({ type: "create_phase", phaseId: "later", name: "Later" }));
  if (d.chance(0.5) && m.elements.later) m = run(m, cmd({ type: "set_active_phase", phaseId: "later" }));
  if (d.chance(0.2)) m = run(m, cmd({ type: "create_group", groupId: "grp-east", name: "East" }), cmd({ type: "set_active_group", groupId: "grp-east" }));
  if (d.chance(0.3)) m = adding(m, grid("ga", "A", 0));
  if (d.chance(0.6)) m = run(m, cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.brick", name: "Brick", color: d.pick(["#222222", "#b3331a"]) } }));
  if (d.chance(0.4)) m = run(m, cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.block_2", name: "Block two", color: "#222222" } }));
  return m;
}

/** An importer of another version: what it made otherwise. */
const OTHER_READING: ReadonlyArray<(m: ModelState) => ModelState> = [
  (m) => m, (m) => m, (m) => m,
  (m) => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).map(([id, el]) => [id, el.kind === "service_catalog" && obj(rec(el).entry).name === "Concrete" ? as({ ...el, entry: { ...obj(rec(el).entry), color: "#777777" } }) : el])) }),
  (m) => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).map(([id, el]) => [id, el.kind === "part_type" ? as({ ...el, definition: { ...obj(rec(el).definition), description: "Old" } }) : el])) }),
];

type Outcome = { readonly text: string; readonly said: string; readonly edits: string } | { readonly refused: string };
function back(m: ModelState, text: string, keep: boolean, placement?: BasePlacement): Outcome {
  try {
    const { bytes, report } = exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text), ...(keep ? { keepOriginal: true } : {}), ...(placement ? { placement } : {}) });
    const words = (warnings: readonly string[], keptOriginal = report.keptOriginal) => JSON.stringify({ ...report, warnings, keptOriginal }).replace(/\\"/g, '"');
    // An edited thing may not be called one that nobody edited, one from before the import, or one not as the file had it all along.
    return { text: textOfBytes(bytes), said: words(report.warnings), edits: words(report.warnings.filter((w) => !/^(Not edited since the import|In the model since before the import|The import used|Imported objects use)/.test(w)), report.keptOriginal.filter((k) => !k.includes("untouched here"))) };
  } catch (err) {
    if (err instanceof IfcBaseRefusal || err instanceof StepPatchError) return { refused: err.message };
    throw err;
  }
}

/** Fields no IFC file has, or that follow from others. The report says of locks in general that the file has none. */
const APART: ReadonlySet<string> = new Set(["version", "authoredRev", "schemaVersion", "classSource", "locked", "valueBasis"]);
/** Whether two values are the same, give or take what a file's own numbers round to, mm. */
function alike(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 0.01;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => alike(v, b[i]));
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  const [x, y] = [obj(a), obj(b)];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => alike(x[k], y[k]));
}
/** A record without what says nothing of the edit: a level's name on what stands on it, and a placement the app leaves behind. With the height of its level. */
function compared(el: BimElement | undefined, elements: ModelState["elements"]): unknown {
  if (!el) return undefined;
  const on = el.id.startsWith("imp.") && el.kind !== "level" ? String(rec(el).levelId ?? obj(rec(el).placement).levelId ?? "") : null;
  const level = on === null ? undefined : elements[on] ?? Object.values(elements).find((l) => l.kind === "level" && l.name === el.partition?.level);
  const fields = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(el)) as Rec).filter(([k]) => !APART.has(k)));
  if (el.kind === "opening" || el.kind === "component") delete fields[el.kind === "opening" ? "position" : "placement"];
  const { ifcSetsOf: _mark, ...provenance } = obj(fields.provenance);
  return { ...fields, provenance, levelMm: level?.kind === "level" ? level.elevationMm : null, partition: { ...obj(fields.partition), level: "" } };
}
/** The words the report could name a record by. Only what the import neither made nor met may be counted by its kind. */
function wordsFor(el: Rec, byGlobalId: ReadonlyMap<string, string>, known: boolean): string[] {
  const id = obj(el.provenance).ifcGlobalId;
  const name = typeof id === "string" ? byGlobalId.get(id) : undefined;
  if (name) return [name];
  const own = [obj(el.entry).name, el.name, el.label].filter((v): v is string => typeof v === "string" && v !== "");
  return known && own.length > 0 ? own : [...own, `(${el.id})`, el.kind.replace(/_/g, " ")];
}

const MODELS = Number(process.env.BASE_RECORD_MODELS ?? 200);
const SEED = Number(process.env.BASE_RECORD_SEED ?? 1);

it(`every edit is refused, written or named, and a record lets through only what it shows to be untouched (${MODELS} models)`, () => {
  const wrong: string[] = [];
  const seen = { written: 0, refused: 0, onlyWithRecord: 0, onlyWithout: 0, moved: 0, asWithout: 0, asks: 0 };
  const texts = [scene(), coloured(), coloured(), scene("mm", (t, _k, ids) => t.type("IFCAIRTERMINALTYPE", "Diffuser type", [ids.diffuser ?? 0]))];
  for (let n = 0; n < MODELS; n++) {
    const d = dice(SEED * 100_000 + n);
    const text = d.pick(texts);
    const [host, link] = [hostOf(d), d.chance(0.3) ? LINK : undefined];
    const { model, stored } = importInto(host, text, "v1", link, {}, d.pick(OTHER_READING));
    const did: string[] = [];
    let m = model;
    for (let i = d.whole(0, 3); i > 0; i--) {
      // Rare by chance alone: a layer set that comes to use a material the import met and didn't use.
      const what = m.elements[BLOCK_TWO] && d.chance(0.25) ? OTHER_LAYER : d.pick(Object.keys(EDITS));
      try {
        m = EDITS[what]?.(m, d, i) ?? m;
        did.push(what);
      } catch { /* nothing to do it to, or the model refuses it */ }
    }
    const where = `seed ${SEED}, model ${n}: ${did.join(", ")}`;
    const bare = without(m, [stored.id]);
    // The import also met materials it only wanted the name of. While nothing uses one, it's like any other of the model's own.
    const namedIn = (elements: ModelState["elements"], el: Rec) => Object.values(elements).some((other) => !isRecord(other) && other.id !== el.id && JSON.stringify(other).includes(`"${String(obj(el.entry).id)}"`));
    const metUsed = ((rec(stored).met ?? []) as Rec[]).filter((el) => el.kind !== "service_catalog" || namedIn(m.elements, el) || namedIn(model.elements, el));
    const known = new Set([...Object.keys(obj(rec(stored).made)), ...metUsed.map((el) => el.id)]);
    const byGlobalId = new Map(rootedEntities(readStep(text)).map((e) => [e.globalId, e.name ?? e.globalId]));
    const [with_, alone] = [new Map<boolean, Outcome>(), new Map<boolean, Outcome>()];
    for (const keep of [false, true]) {
      const [r, plain] = [back(m, text, keep), back(bare, text, keep, link)];
      with_.set(keep, r);
      alone.set(keep, plain);
      if ("refused" in r) {
        seen.refused += 1;
        if (!("refused" in plain)) seen.onlyWithout += 1;
        if (!("refused" in plain) && process.env.BASE_RECORD_MODELS) process.stdout.write(`only without: ${where}, ${keep}: ${r.refused.slice(0, 400)}\n`);
        continue;
      }
      seen.written += 1;
      if ("refused" in plain) seen.onlyWithRecord += 1;
      if (r.text !== text) seen.moved += 1;
      // What the new file gives, beside what the model had before the import.
      const source = readIfcSource(r.text, { sourceId: "ver-v1", label: "Sample shell", disciplines: ["architecture"], ...(link ? { placement: link } : {}) });
      const file = all(() => landImport(host, planIfcImport(source, { model: host, referenceId: "ref", sourceKey: "v1" }).records)).model.elements;
      const users = JSON.stringify(Object.values(file).filter((el) => el.id.startsWith("imp.") || !host.elements[el.id]));
      for (const id of new Set([...Object.keys(m.elements), ...Object.keys(file)])) {
        const [now, then] = [m.elements[id], file[id]];
        const el = now ?? then;
        if (!el || id === stored.id || el.kind === "organization" && obj(rec(el).entry).type === "settings" || alike(compared(now, m.elements), compared(then, file))) continue;
        // What the model had of its own and no longer has isn't in the file either way, unless an object of the file uses it.
        if (!now && host.elements[id] && el.kind !== "level" && !users.includes(`"${String(obj(rec(el).entry).id)}"`)) continue;
        const words = wordsFor(rec(el), byGlobalId, known.has(id));
        const edited = !alike(compared(now, m.elements), compared(model.elements[id], model.elements));
        if (!words.some((w) => (edited ? r.edits : r.said).includes(w))) wrong.push(`${where}: ${words.join(" / ")} (${id}) isn't as in the new file, and the report doesn't ${edited ? "say it was edited" : "name it"}: ${r.said}`);
      }
    }
    // With a record that can't be gone by: the same as without one.
    const spoiled = d.pick([{ storeysUnknown: ["x"] }, { phase: 3 }, { leftOut: ["storeys"], storeys: undefined }, { storeys: { other: "L1" } }, "two", "two places"] as const);
    const elsewhere = { ...rec(stored).file as object, placement: { ...LINK, dx: LINK.dx + d.whole(1, 9) * 100 } };
    const bad = typeof spoiled === "string" ? adding(m, { ...rec(stored), id: "imp.v1.import.0000000000000000", ...(spoiled === "two" ? {} : { file: elsewhere }) }) : patched(m, stored.id, spoiled);
    for (const [keep, plain] of alone) {
      const r = back(bad, text, keep, link ?? (spoiled === "two places" ? { dx: 0, dy: 0, dz: 0, rotationDeg: 0 } : undefined));
      if ("refused" in r !== "refused" in plain || ("text" in r && "text" in plain && r.text !== plain.text)) wrong.push(`${where}: a record that can't be gone by (${JSON.stringify(spoiled)}) changes the outcome: ${JSON.stringify([plain, r]).slice(0, 2000)}`);
      seen.asWithout += 1;
      // A damaged record has no place to go by.
      if (typeof spoiled !== "string" && "phase" in spoiled) continue;
      const taken = back(bad, text, keep);
      // Where the records disagree on the link's place, or are contradicted, it isn't taken unasked. Nor is the file's own.
      const asks = "refused" in taken && taken.refused.includes("Give the place it sat at with --base-placement");
      if (spoiled === "two places" || (link && asks && typeof spoiled !== "string" && "storeys" in spoiled && !("leftOut" in spoiled))) {
        if (!asks) wrong.push(`${where}: two places, and one is taken unasked: ${JSON.stringify(taken).slice(0, 2000)}`);
        seen.asks += 1;
        continue;
      }
      // Nothing speaks against it in the others, so it needn't be given.
      if (JSON.stringify(taken) !== JSON.stringify(r)) wrong.push(`${where}: the kept place isn't taken when nobody gives it: ${JSON.stringify([r, taken]).slice(0, 2000)}`);
    }
    // Leaving the option out never writes more.
    if (!("refused" in (with_.get(false) as Outcome)) && "refused" in (with_.get(true) as Outcome)) wrong.push(`${where}: --keep-original stops it`);
  }
  if (process.env.BASE_RECORD_MODELS) process.stdout.write(`${JSON.stringify(seen)}\n`);
  expect(wrong.slice(0, 10)).toEqual([]);
  // It has to have tried each.
  for (const [what, times] of Object.entries(seen)) if (what !== "onlyWithout") expect([what, times > 0]).toEqual([what, true]);
});
