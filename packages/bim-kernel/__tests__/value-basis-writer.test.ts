/**
 * @jest-environment node
 *
 * #2315: `set_element_basis` writes where one value, or a whole record, came from, and
 * `basisInputsOf` / `summarizeBasis` carry it into a result. Fails on the code before: no
 * command wrote `valueBasis` or `provenance.basis`, and nothing named a result's placeholders.
 */
import { z } from "zod";
import { intentHolds } from "../src/command-core";
import { asElementId, DEFAULT_SETTINGS, withUpgradePolicy, type BimElement, type ExecuteResult, type ModelState } from "../src";
import { basisInputOf, basisInputsOf, readValueBasis, rollupBasis, summarizeBasis, valueBasisProblem, VALUES_BASIS_FEATURE } from "../src/basis";
import { elementCommandSchemas, executeElementCommand } from "../src/elements";

const parse = (c: unknown) => z.discriminatedUnion("type", [...elementCommandSchemas]).parse(c);
const base = { version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" as const } };

function model(): ModelState {
  const els: BimElement[] = [
    { id: asElementId("lvl-1"), version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    { ...base, id: asElementId("w1"), kind: "wall", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 200, height: 3000, wallType: "Exterior" },
  ];
  return { modelId: "value-basis", revision: 3 as ModelState["revision"], elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

const allPeers = <T>(fn: () => T): T => withUpgradePolicy(() => true, fn);
const run = (m: ModelState, c: unknown): ExecuteResult => allPeers(() => executeElementCommand(m, parse(c)));
function ok(r: ExecuteResult): ModelState {
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}
const wall = (m: ModelState) => m.elements["w1"] as BimElement & { valueBasis?: Record<string, unknown>; provenance?: Record<string, unknown>; height?: number; start?: unknown };

const measured = { maturity: "measured", source: { kind: "survey", ref: "Site visit 2026-11-04" } };
const estimated = { maturity: "rule_of_thumb", source: { kind: "old_drawings", ref: "1962 section A" } };

describe("set_element_basis", () => {
  it("saves a measured length and an estimated height apart, and clearing one leaves the other and the geometry (#820)", () => {
    let m = ok(run(model(), { type: "set_element_basis", elementId: "w1", key: "length", basis: measured }));
    m = ok(run(m, { type: "set_element_basis", elementId: "w1", key: "height", basis: estimated }));
    expect(wall(m).valueBasis).toEqual({ length: measured, height: estimated });
    // Reopened elsewhere: the stored record is plain JSON.
    const reopened: ModelState = JSON.parse(JSON.stringify(m));
    m = ok(run(reopened, { type: "set_element_basis", elementId: "w1", key: "height", basis: null }));
    expect(wall(m).valueBasis).toEqual({ length: measured });
    expect(wall(m)).toMatchObject({ height: 3000, start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 200 });
    // A cleared value falls back to the record's basis, which is not recorded here.
    expect(readValueBasis(m.elements["w1"]!, "height").known).toBe(false);
    m = ok(run(m, { type: "set_element_basis", elementId: "w1", key: "length", basis: null }));
    expect(wall(m)).not.toHaveProperty("valueBasis");
  });

  it("sets and clears the whole record's basis without touching value entries or other provenance", () => {
    let m = ok(run(model(), { type: "set_element_basis", elementId: "w1", key: "height", basis: estimated }));
    m = ok(run(m, { type: "set_element_basis", elementId: "w1", basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder" } } }));
    expect(wall(m).provenance).toEqual({ basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder" } } });
    expect(readValueBasis(m.elements["w1"]!, "length")).toMatchObject({ known: true, basis: { maturity: "assumed" } });
    const withSource: ModelState = { ...m, elements: { ...m.elements, w1: { ...m.elements["w1"]!, provenance: { ...wall(m).provenance, source: "ifc" } } as BimElement } };
    m = ok(run(withSource, { type: "set_element_basis", elementId: "w1", basis: null }));
    expect(wall(m).provenance).toEqual({ source: "ifc" });
    expect(wall(m).valueBasis).toEqual({ height: estimated });
  });

  it("records the write by its field, so two people changing the same entry conflict", () => {
    const r = run(model(), { type: "set_element_basis", elementId: "w1", key: "height", basis: estimated });
    if (!r.ok) throw new Error(r.error.message);
    expect(JSON.stringify(r)).toContain("valueBasis.height");
    expect(r.summary?.join(" ")).toMatch(/Recorded .* height as rule of thumb \(old_drawings: 1962 section A\)/);
  });

  it("can verify setting and clearing a record or a dotted value key", () => {
    for (const key of [undefined, "qto.length"]) {
      const set = { type: "set_element_basis", elementId: "w1", key };
      const first = run(model(), { ...set, basis: measured });
      if (!first.ok) throw new Error(first.error.message);
      const clear = run(first.model, { ...set, basis: null });
      if (!clear.ok) throw new Error(clear.error.message);
      expect(first.intents).toHaveLength(1);
      expect(clear.intents).toHaveLength(1);
      expect(first.intents.every((intent) => intentHolds(first.model, intent))).toBe(true);
      expect(first.intents.some((intent) => intentHolds(clear.model, intent))).toBe(false);
      expect(clear.intents.every((intent) => intentHolds(clear.model, intent))).toBe(true);
    }
  });

  it("refuses an unknown rung, an unknown source, a misspelled field and an older peer", () => {
    const set = { type: "set_element_basis", elementId: "w1", key: "height" };
    const rung = run(model(), { ...set, basis: { maturity: "guessed" } });
    expect(rung.ok ? "" : rung.error.message).toMatch(/isn't a rung this model knows/);
    const source = run(model(), { ...set, basis: { maturity: "assumed", source: { kind: "hearsay" } } });
    expect(source.ok ? "" : source.error.message).toMatch(/isn't a known source/);
    expect(() => parse({ ...set, basis: { maturity: "assumed", flags: { byEye: true } } })).toThrow();
    const older = withUpgradePolicy((feature) => feature !== VALUES_BASIS_FEATURE, () => executeElementCommand(model(), parse({ ...set, basis: estimated })));
    expect(older.ok ? "" : older.error.message).toMatch(/older version/);
  });

  it("refuses to annotate a removed wall", () => {
    const m = model();
    const removed = { ...m, elements: { ...m.elements, w1: { ...m.elements["w1"]!, deleted: true } } };
    const result = run(removed, { type: "set_element_basis", elementId: "w1", basis: measured });
    expect(result).toMatchObject({ ok: false, error: { code: "element_not_found" } });
  });

  it("refuses a record that is not an element", () => {
    const r = run(model(), { type: "set_element_basis", elementId: "lvl-1", basis: estimated });
    expect(r.ok).toBe(false);
  });
});

describe("basisInputsOf and summarizeBasis", () => {
  it("names the weakest rung and every placeholder, and keeps a placeholder record under a measured value", () => {
    let m = ok(run(model(), { type: "set_element_basis", elementId: "w1", basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder wall" } } }));
    m = ok(run(m, { type: "set_element_basis", elementId: "w1", key: "length", basis: measured }));
    const w = m.elements["w1"]!;
    const length = basisInputsOf(w, "length");
    expect(length.map((i) => [i.key ?? "(record)", i.from, i.words])).toEqual([["(record)", "record", "Assumed"], ["length", "value", "Measured"]]);
    const height = basisInputsOf(w, "height");
    expect(height.map((i) => [i.key, i.from, i.words])).toEqual([["height", "record", "Assumed"]]);
    const s = summarizeBasis([...length, ...height]);
    expect(s.weakest).toBe("assumed");
    expect(s.placeholders).toHaveLength(2);
    expect(s.summary).toBe("Weakest: Assumed. Depends on 2 placeholders: wall w1, wall w1 height.");
  });

  it("keeps both the placeholder and the unranked basis when their order is unknown", () => {
    const future = { maturity: "zz.future_rung" };
    const assumed = { maturity: "assumed" };
    for (const [record, field] of [[future, assumed], [assumed, future]]) {
      const el = { ...model().elements["w1"]!, provenance: { basis: record }, valueBasis: { height: field } } as BimElement;
      const result = summarizeBasis(basisInputsOf(el, "height"));
      expect(result.weakest).toBe("assumed");
      expect(result.unranked).toHaveLength(1);
      expect(result.placeholders).toHaveLength(1);
    }
  });

  it("says what is not recorded and what it can't rank, never guessing a rung", () => {
    const m = model();
    const odd = { ...m.elements["w1"]!, valueBasis: { height: { maturity: "zz.future_rung" } } } as BimElement;
    const s = summarizeBasis([...basisInputsOf(m.elements["w1"]!, "length"), ...basisInputsOf(odd, "height")]);
    expect(s.weakest).toBeNull();
    expect(s.notRecorded.map((i) => i.key)).toEqual(["length"]);
    expect(s.unranked.map((i) => i.basis?.maturity)).toEqual(["zz.future_rung"]);
    expect(s.summary).toBe("No input has a known rung. Not recorded: wall w1 length. Rung not known here: wall w1 height (zz.future_rung).");
  });

  it("validates ValueBasis strictly and rolls up explicit counts by maturity", () => {
    expect(valueBasisProblem({ maturity: "measured", source: { kind: "survey", ref: "Site survey" }, confidence: "high" })).toBeNull();
    expect(valueBasisProblem({ maturity: "made_up" })).toMatch(/isn't a rung this model knows/);
    expect(valueBasisProblem({ maturity: "measured", source: { kind: "rumor" } })).toMatch(/isn't a known source/);
    expect(valueBasisProblem({ maturity: "measured", extra: true })).toMatch(/Unrecognized key/);

    const rollup = rollupBasis([
      basisInputOf({ elementId: "r1", key: "a", kind: "requirement" }, { maturity: "measured", source: { kind: "vendor_doc", ref: "Table 1" } }),
      basisInputOf({ elementId: "r1", key: "b", kind: "requirement" }, { maturity: "assumed", source: { kind: "person", ref: "Placeholder" } }),
      basisInputOf({ elementId: "r1", key: "c", kind: "requirement" }, { maturity: "rule_of_thumb" }),
      basisInputOf({ elementId: "r1", key: "d", kind: "requirement" }, null),
    ]);
    expect(rollup.weakest).toBe("assumed");
    expect(rollup.weakestWords).toBe("Assumed");
    expect(rollup.counts).toEqual({
      total: 4,
      notRecorded: 1,
      placeholder: 1,
      unranked: 0,
      byMaturity: { measured: 1, assumed: 1, rule_of_thumb: 1 },
    });
    expect(rollup.notRecorded.map((i) => i.key)).toEqual(["d"]);
    expect(rollup.placeholders.map((i) => i.key)).toEqual(["b"]);
  });
});

it("respects an existing-conditions lock for both an entry and the record", () => {
  const locked = ok(allPeers(() => executeElementCommand(model(), parse({
    type: "lock_elements", elementIds: ["w1"], state: "existing", reason: "Surveyed wall",
  }), { actorId: "fixture" })));
  for (const change of [{ key: "height", basis: measured }, { basis: { maturity: "assumed" } }]) {
    const result = run(locked, { type: "set_element_basis", elementId: "w1", ...change });
    expect(result.ok ? "" : result.error.message).toMatch(/locked as existing conditions.*Surveyed wall/);
  }
});
