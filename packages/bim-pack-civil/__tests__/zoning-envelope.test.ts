/**
 * @jest-environment node
 *
 * The zoning envelope (#2148, first slice): the buildable footprint derived
 * from a setback per parcel edge. A convex lot is exact, a concave lot is
 * flagged approximate, nothing is assumed for a missing setback, an
 * unverified setback leaves it not checked, and a drawn setback zone that
 * reaches past a setback is caught.
 */
import { buildSheetSceneFor, DEFAULT_SETTINGS, planCommit, sceneToSvg, sheetDependsOn, withUpgradePolicy, type Changeset, type Command, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { WHOLE_MODEL_READ_SCOPE, bindModelPacks } from "@permitzip/bim-pack";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "../src/site-layout";
import { evaluateZoningEnvelope, type ZoningEnvelopeInput, type ZoningEnvelopeResult } from "../src/zoning-envelope";
import { ZONING_ENVELOPE_SHEET, zoningEnvelopeInputFromSheet, zoningEnvelopeSheetOptions, zoningEnvelopeSheetSpec } from "../src/zoning-envelope-sheet";
import { CIVIL_SET, FT, commit } from "./fixtures/synthetic-site";

const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];
const SF = FT * FT;
const sf = (mm2: number | null) => (mm2 === null ? null : Math.round(mm2 / SF));
const ft = (p: Vec2) => ({ x: Math.round((p.x / FT) * 1000) / 1000, y: Math.round((p.y / FT) * 1000) / 1000 });

function site(modelId: string, outline: readonly Vec2[], extra: readonly unknown[] = []): ModelState {
  bindModelPacks(modelId, CIVIL_SET);
  let m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const step of [
    { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 },
    { type: "create_zone", zoneId: "parcel", name: "Lot 7", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "lvl", outline } },
    ...extra,
  ]) m = commit(m, step);
  return m;
}

const src = (what: string) => ({ source: `Test table, ${what}`, verified: true as const });
const setbacks = { front: { valueMm: 20 * FT, ...src("front") }, side: { valueMm: 5 * FT, ...src("side") }, rear: { valueMm: 15 * FT, ...src("rear") } };

function run(model: ModelState, input: Partial<ZoningEnvelopeInput> = {}): ZoningEnvelopeResult {
  const out = evaluateZoningEnvelope(model, { parcelId: "parcel", display: "imperial", edges: ["front", "side", "rear", "side"], setbacks, ...input }, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

describe("zoning envelope", () => {
  test("a rectangular lot: each edge moves in by its role's setback, exactly", () => {
    const env = run(site("ze-rect", rect(0, 0, 100, 200)));
    expect(env.state).toBe("derived");
    expect(env.geometry).toBe("exact");
    // Front (south) 20, sides 5, rear (north) 15: 90 × 165 ft.
    expect(env.footprint?.map(ft)).toEqual([{ x: 5, y: 20 }, { x: 95, y: 20 }, { x: 95, y: 185 }, { x: 5, y: 185 }]);
    expect(sf(env.footprintAreaMm2)).toBe(14_850);
    expect(sf(env.parcelAreaMm2)).toBe(20_000);
    expect(env.edges.map((e) => [e.role, e.setbackMm === null ? null : Math.round(e.setbackMm / FT), e.source])).toEqual([
      ["front", 20, "Test table, front"], ["side", 5, "Test table, side"], ["rear", 15, "Test table, rear"], ["side", 5, "Test table, side"],
    ]);
  });

  test("a clockwise outline gives the same footprint, counter-clockwise", () => {
    const cw = [pt(0, 0), pt(0, 200), pt(100, 200), pt(100, 0)];
    const env = run(site("ze-cw", cw), { edges: ["side", "rear", "side", "front"] });
    expect(sf(env.footprintAreaMm2)).toBe(14_850);
    const fp = env.footprint ?? [];
    const signed = fp.reduce((a, p, i) => { const q = fp[(i + 1) % fp.length] as Vec2; return a + p.x * q.y - q.x * p.y; }, 0);
    expect(signed).toBeGreaterThan(0);
  });

  test("a sloping (convex) front edge is cut exactly, and setbacks that meet leave nothing", () => {
    const env = run(site("ze-trap", [pt(0, 0), pt(100, 0), pt(80, 60), pt(20, 60)]), { edges: ["front", "side", "rear", "side"], setbacks: { ...setbacks, rear: { valueMm: 10 * FT, ...src("rear") } } });
    expect(env.geometry).toBe("exact");
    expect(env.footprint?.length).toBe(4);
    const all = run(site("ze-none", rect(0, 0, 30, 30)));
    expect(all.state).toBe("derived");
    expect(all.footprint).toEqual([]);
    expect(all.footprintAreaMm2).toBe(0);
    expect(all.reasons.join(" ")).toMatch(/no buildable footprint/);
  });

  test("an L-shaped lot is flagged approximate, never exact", () => {
    const l = [pt(0, 0), pt(100, 0), pt(100, 60), pt(40, 60), pt(40, 120), pt(0, 120)];
    const env = run(site("ze-l", l), { edges: ["front", "side", "rear", "side", "rear", "side"], setbacks: { front: { valueMm: 10 * FT, ...src("f") }, side: { valueMm: 10 * FT, ...src("s") }, rear: { valueMm: 10 * FT, ...src("r") } } });
    expect(env.state).toBe("derived");
    expect(env.geometry).toBe("approximate");
    expect(env.reasons.join(" ")).toMatch(/Approximate: the parcel is concave/);
    expect(env.footprint?.map(ft)).toEqual([{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 50 }, { x: 30, y: 50 }, { x: 30, y: 110 }, { x: 10, y: 110 }]);
  });

  test.each(["forward", "reverse"])("keeps a small inside corner on a large parcel, %s", (order) => {
    const lot = [[0, 0], [100000, 0], [100000, 100000], [50025, 100000], [50025, 99950], [49975, 99950], [49975, 100000], [0, 100000]]
      .map(([x, y]) => ({ x: x!, y: y! }));
    if (order === "reverse") lot.reverse();
    const env = run(site("ze-notch-" + order, lot), { edges: lot.map(() => "side"), setbacks: { side: { valueMm: 0, ...src("side") } } });
    expect(env.geometry).toBe("approximate");
    expect(env.footprintAreaMm2).toBeCloseTo(9_999_997_500, 3);
  });

  test("compares both boundaries, allowing split edges but not an 800 mm chamfer", () => {
    const square = [{ x: 0, y: 0 }, { x: 100000, y: 0 }, { x: 100000, y: 100000 }, { x: 0, y: 100000 }];
    const read = (d: number) => {
      const outline = [{ x: 5000 + d, y: 5000 }, { x: 50000, y: 5000 }, { x: 95000, y: 5000 },
        { x: 95000, y: 95000 }, { x: 5000, y: 95000 }, { x: 5000, y: 5000 + d }];
      const m = site("ze-chamfer-" + d, square, [{ type: "create_zone", zoneId: "drawn", name: "Setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline } }]);
      return run(m, { edges: square.map(() => "side"), setbacks: { side: { valueMm: 5000, ...src("side") } } }).drawn;
    };
    expect(read(800)?.fit).toBe("inside");
    expect(read(1)?.fit).toBe("matches");
  });

  test.each([10, 11])("blocks a neck whose offset touches or overlaps at %i m", (setback) => {
    const outline = [[0, 0], [100, 0], [100, 40], [200, 40], [200, 0], [300, 0], [300, 100], [200, 100], [200, 60], [100, 60], [100, 100], [0, 100]]
      .map(([x, y]) => ({ x: x! * 1000, y: y! * 1000 }));
    const env = run(site("ze-neck-" + setback, outline), {
      edges: outline.map(() => "side"), setbacks: { side: { valueMm: setback * 1000, ...src("side") } },
    });
    expect(env.state).toBe("blocked");
    expect(env.footprint).toBeNull();
  });

  test("a concave lot whose offset folds over itself is blocked, not guessed", () => {
    const l = [pt(0, 0), pt(100, 0), pt(100, 60), pt(40, 60), pt(40, 120), pt(0, 120)];
    const big = { valueMm: 25 * FT, ...src("big") };
    const env = run(site("ze-fold", l), { edges: ["front", "side", "rear", "side", "rear", "side"], setbacks: { front: big, side: big, rear: big } });
    expect(env.state).toBe("blocked");
    expect(env.footprint).toBeNull();
    expect(env.reasons[0]).toMatch(/general polygon offset/);
  });

  test("a missing role or setback gives not_checked with no footprint; nothing is assumed", () => {
    const noEdges = run(site("ze-miss1", rect(0, 0, 100, 200)), { edges: undefined });
    expect(noEdges.state).toBe("not_checked");
    expect(noEdges.footprint).toBeNull();
    expect(noEdges.missing[0]).toMatch(/edges/);
    expect(noEdges.edges).toHaveLength(4);
    const noRear = run(site("ze-miss2", rect(0, 0, 100, 200)), { setbacks: { front: setbacks.front, side: setbacks.side } });
    expect(noRear.state).toBe("not_checked");
    expect(noRear.footprint).toBeNull();
    expect(noRear.missing).toEqual(["setbacks.rear (the rear setback, with its source)"]);
  });

  test("an unverified setback shows the footprint but stays not_checked", () => {
    const env = run(site("ze-unv", rect(0, 0, 100, 200)), { setbacks: { ...setbacks, rear: { valueMm: 15 * FT, source: "Draft table" } } });
    expect(env.state).toBe("not_checked");
    expect(env.unverified).toEqual(["rear setback"]);
    expect(sf(env.footprintAreaMm2)).toBe(14_850);
    expect(env.edges[2]?.verified).toBe(false);
  });

  test("a setback can come from the feet value stored on the parcel, named as its source", () => {
    const m = site("ze-stored", rect(0, 0, 100, 200), [{ type: "set_element_values", elementIds: ["parcel"], values: { [SITE_LAYOUT_PARAM.rearSetbackFt]: 15 } }]);
    const env = run(m, { setbacks: { ...setbacks, rear: { fromParcel: true, verified: true } } });
    expect(env.state).toBe("derived");
    expect(sf(env.footprintAreaMm2)).toBe(14_850);
    expect(env.edges[2]?.source).toBe("Stored on the parcel as civil.rear_setback_ft (Lot 7)");
    const none = run(site("ze-stored-none", rect(0, 0, 100, 200)), { setbacks: { ...setbacks, rear: { fromParcel: true } } });
    expect(none.missing[0]).toMatch(/stores no rear setback/);
  });

  test("the wrong number of roles is refused by name", () => {
    const env = run(site("ze-count", rect(0, 0, 100, 200)), { edges: ["front", "side", "rear"] });
    expect(env.state).toBe("blocked");
    expect(env.reasons[0]).toMatch(/4 edges but 3 roles/);
  });

  test("a drawn setback zone is checked against the derived footprint", () => {
    const zone = (outline: readonly Vec2[]) => [{ type: "create_zone", zoneId: "drawn", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline } }];
    const match = run(site("ze-d1", rect(0, 0, 100, 200), zone(rect(5, 20, 95, 185))));
    expect(match.drawn?.fit).toBe("matches");
    const smaller = run(site("ze-d2", rect(0, 0, 100, 200), zone(rect(10, 25, 90, 180))));
    expect(smaller.drawn?.fit).toBe("inside");
    // Drawn for a 10 ft rear setback while the code asks 15: it reaches 5 ft past the rear setback.
    const stale = run(site("ze-d3", rect(0, 0, 100, 200), zone(rect(5, 20, 95, 190))));
    expect(stale.drawn?.fit).toBe("outside");
    expect(stale.drawn?.breaches).toEqual([{ edge: 2, role: "rear", overMm: expect.closeTo(5 * FT, 3) }]);
    expect(stale.drawn?.message).toMatch(/reaches past the rear setback on edge 2 by 5 ft\. It is stale or drawn wrong\./);
  });

  test("distinguishes a narrow notch from an exact fit and reports small breaches", () => {
    const zone = (outline: readonly Vec2[]) => [{ type: "create_zone", zoneId: "drawn", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline } }];
    const footprint = rect(5, 20, 95, 185);
    const notch = [pt(5, 20), pt(30, 20), pt(30, 21), pt(31, 21), pt(31, 20), ...footprint.slice(1)];
    expect(run(site("ze-recess", rect(0, 0, 100, 200), zone(notch))).drawn?.fit).toBe("inside");
    const over = site("ze-small", rect(0, 0, 100, 200), zone(rect(5, 20, 95, 185 + 2 / FT)));
    expect(run(over, { display: "metric" }).drawn?.message).toContain("edge 2 by 2 mm");
    expect(run(over).drawn?.message).not.toContain("by 0 ft");
  });

  test("blocks a deleted parcel or explicitly selected setback", () => {
    const m = site("ze-deleted", rect(0, 0, 100, 200), [
      { type: "create_zone", zoneId: "drawn", name: "Lot 7 setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(5, 20, 95, 185) } },
    ]);
    for (const id of ["parcel", "drawn"]) {
      const zone = m.elements[id];
      if (zone?.kind !== "zone") throw new Error("Test zone missing");
      const deleted = { ...zone, deleted: true };
      const env = run({ ...m, elements: { ...m.elements, [id]: deleted } }, { drawnZoneId: "drawn" });
      expect(env.state).toBe("blocked");
      expect(env.drawn).toBeNull();
    }
  });

  test("a report without a viewport tracks the first setback and its undo", () => {
    const sheetId = "report";
    const options = zoningEnvelopeSheetOptions({ parcelId: "parcel", display: "imperial", edges: ["front", "side", "rear", "side"], setbacks }).options;
    const m = site("ze-watch", rect(0, 0, 100, 200), [
      { type: "create_sheet", sheetId, number: "C-1", name: "Parcel checks", discipline: "civil" },
      { type: "add_field_block", itemId: "report-block", sheetId, at: { x: 50, y: 60 }, textSize: 2.2,
        block: { subjectId: "parcel", title: "Lot 7", template: "Zoning envelope", calc: { template: ZONING_ENVELOPE_SHEET.id, options } } },
    ]);
    const page = (state: ModelState) => sceneToSvg(buildSheetSceneFor(state, sheetId, { projectName: "Lot 7" }));
    const change = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const out = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "ze-" + command.type, baseRevision: head.revision, actor: { id: "ze", name: "Site", kind: "human" }, command,
      }, () => "2026-12-28T12:00:00.000Z", history));
      if (!out.ok) throw new Error(out.error.message);
      return out;
    };
    expect(page(m)).not.toContain("Drawn setback zone");
    const watches = sheetDependsOn(m, sheetId);
    const { model: next, changeset } = change(m, { type: "create_zone", zoneId: "drawn", name: "Setbacks", purpose: SITE_LAYOUT_CLASS.setback, outline: { levelId: "lvl", outline: rect(5, 20, 95, 185) } });
    expect(watches("drawn", next.elements.drawn)).toBe(true);
    expect(page(next)).toContain("Drawn setback zone");
    const { model: undone } = change(next, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(page(undone)).not.toContain("Drawn setback zone");
  });

  test("metric display prints metres, and the sheet round-trips its options", () => {
    const m = site("ze-sheet", rect(0, 0, 100, 200));
    const input: ZoningEnvelopeInput = { parcelId: "parcel", display: "metric", edges: ["front", "side", "rear", "side"], setbacks: { ...setbacks, rear: { fromParcel: true, source: "Parcel record" } } };
    const { subjectId, options } = zoningEnvelopeSheetOptions(input);
    expect(options).toMatchObject({ edges: "front,side,rear,side", rear: "parcel", rearSource: "Parcel record" });
    expect(zoningEnvelopeInputFromSheet(subjectId, options)).toMatchObject({ parcelId: "parcel", edges: ["front", "side", "rear", "side"], setbacks: { rear: { fromParcel: true, source: "Parcel record" } } });
    const env = run(m, { display: "metric" });
    const spec = zoningEnvelopeSheetSpec(env);
    expect(spec.sections?.[0]?.rows[0]?.slice(0, 4)).toEqual(["0", "front", "30.48 m", "6.1 m"]);
    expect(spec.inputs.find((i) => i.key === "footprint_area")?.bind).toEqual({ from: "typed", value: 1380 });
    const built = ZONING_ENVELOPE_SHEET.build(m, { subjectId: "parcel", options: zoningEnvelopeSheetOptions({ ...input, display: "imperial", setbacks }).options } as never);
    expect("refused" in built ? built.refused : built.title).toBe("Zoning envelope: Lot 7");
  });
});
