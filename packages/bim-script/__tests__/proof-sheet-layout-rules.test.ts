/**
 * @jest-environment node
 *
 * `documents.proofSheet` and `documents.inspectSheetLayout` judge a sheet's layout by the same rules as the
 * warning an edit gets. Reported on a 36x24 sheet: a plan whose frame was x 218.97, y 14.39 (top-down paper mm),
 * 162.06 x 161.23 got "runs past the sheet's drawing area" when applied, yet proofSheet reported 0 findings and
 * inspectSheetLayout no outOfBounds (it measured from the border, without the drawing area's 6 mm band). And a
 * schedule whose footer notes ran down onto the schedule under it passed both. Also: a long title block value fits.
 */
import { DEFAULT_SETTINGS, DRAFTING_CAD_STANDARDS_FEATURE, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, documents, drafting, runScript, sliceModel, units, type ProofSheetReport, type SheetLayoutInspection } from "../src";

const empty = (): ModelState => ({
  modelId: "proof-layout-rules",
  revision: 0 as Revision,
  elements: { L1: { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "L1", elevationMm: 0 } as ModelState["elements"][string] },
  connections: [],
  settings: DEFAULT_SETTINGS,
});

interface Out {
  readonly layout: SheetLayoutInspection;
  readonly proof: ProofSheetReport;
}

async function layoutAndProof(build: Parameters<typeof defineScript>[0]["run"], features: readonly string[] = []): Promise<Out & { readonly bad?: ProofSheetReport }> {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: build });
  const model = empty();
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:proof-layout-rules" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  const bad = out.report?.find((r) => r.label === "bad")?.value as ProofSheetReport | undefined;
  return { ...(out.report?.find((r) => r.label === "out")?.value as Out), ...(bad ? { bad } : {}) };
}

describe("proofSheet and inspectSheetLayout use the drawing area an edit is warned about", () => {
  const plan = (top: number) =>
    layoutAndProof((ctx) => {
      // 162.06 x 161.23 mm on paper at 1/4" = 1'-0" (48).
      const crop = { from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(162.06 * 48), y: units.mm(161.23 * 48) } };
      const v = documents.planView(ctx, { id: "v-plan", level: "L1", name: "Level 1 Plan", scale: 48, crop });
      const sh = documents.sheet(ctx, { id: "sh", number: "S-101", name: "FOUNDATION PLAN" });
      documents.place(ctx, sh, v, { x: units.mm(218.97 + 162.06 / 2), y: units.mm(top + 161.23 / 2) }, 48);
      ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sh), proof: documents.proofSheet(ctx, sh) });
    });

  it("reports one collision with the total area of the separate title and north arrow", async () => {
    const { layout, proof } = await layoutAndProof(ctx => {
      const sh = documents.sheet(ctx, { number: "A-101", name: "Floor Plan" });
      const crop = { from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(9600), y: units.mm(4800) } };
      for (const [name, y] of [["upper", 150], ["lower", 255]] as const) {
        const v = documents.planView(ctx, { level: "L1", name, scale: 48, crop });
        documents.place(ctx, sh, v, { x: units.mm(300), y: units.mm(y) }, 48);
      }
      ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sh), proof: documents.proofSheet(ctx, sh) });
    });
    // The lower frame starts at y = 205. Title reaches 213.5, arrow reaches 221.
    expect(layout.overlaps).toMatchObject([{ overlapAreaMm2: 120 * 8.5 + 12 * 16 }]);
    expect(proof.findings.filter(f => f.kind === "viewport_overlap")).toHaveLength(1);
  });

  it("finds sheet note text under a bottom title strip without counting the empty width of another note", async () => {
    const { layout, proof } = await layoutAndProof(ctx => {
      const titleBlockRow = documents.titleBlockDefinition({
        orientation: "bottom", stripHeight: units.mm(55),
        slots: [{ kind: "graphic", texts: [{ field: "sheet_number", x: 10, y: 34, capMm: 10 }] }],
      });
      const sheet = documents.sheet(ctx, { number: "G-062", name: "NOTES", titleBlockRow });
      drafting.note(ctx, { view: sheet, at: { x: units.mm(850), y: units.mm(70) }, width: units.mm(90), text: "CLEAR" });
      drafting.note(ctx, { view: sheet, at: { x: units.mm(70), y: units.mm(540) }, width: units.mm(90), text: "CHECK LEVELS" });
      ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sheet), proof: documents.proofSheet(ctx, sheet, { kinds: ["note_overhang"] }) });
    });
    expect(layout.outOfBounds).toHaveLength(1);
    expect(proof.counts.note_overhang).toBe(1);
    expect(proof.findings).toEqual([expect.objectContaining({ kind: "note_overhang", ids: [layout.outOfBounds[0]?.id] })]);
  });

  describe("a sheet's own lists and tables", () => {
    const keynotes = Array.from({ length: 6 }, (_, i) => ({ key: String(i + 1), text: `KEYNOTE ${i + 1}` }));

    it.each([false, true])("checks a note against printed table words, leaving blank paper usable (labelsOnly=%s)", async labelsOnly => {
      const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
      const check = (x: number, y: number) => layoutAndProof(ctx => {
        const sheet = documents.sheet(ctx, { number: "A-302", name: "FINISHES" });
        documents.keynoteList(ctx, sheet, at(120, 160), { title: "FINISH KEYNOTES", keynotes, keyScope: "all_defined" });
        drafting.note(ctx, { view: sheet, at: at(x, y), width: units.mm(90), text: "VERIFY" });
        ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sheet), proof: documents.proofSheet(ctx, sheet, { labelsOnly }) });
      });
      for (const [x, y, words] of [[121, 161, "FINISH KEYNOTES"], [134, 171, "KEYNOTE 1"]] as const) {
        const { layout, proof } = await check(x, y);
        expect(layout.overlaps).toHaveLength(1);
        expect(proof.findings).toEqual([expect.objectContaining({
          kind: "collision", ids: expect.arrayContaining(layout.items.map(item => item.id)), message: expect.stringContaining(words),
        })]);
      }
      // The same row still occupies this paper, but its text ends left of the note.
      const clear = await check(222, 171);
      expect(clear.layout.overlaps).toHaveLength(1);
      expect(clear.proof.findings).toEqual([]);
    });

    it.each([false, true])("checks the white mask past a short note line against the table title (labelsOnly=%s)", async labelsOnly => {
      const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
      const check = (mask: boolean) => layoutAndProof(ctx => {
        const sheet = documents.sheet(ctx, { number: "M-01", name: "Notes" });
        documents.keynoteList(ctx, sheet, at(120, 160), { title: "SUPPLY NOTES", keynotes: [{ key: "1", text: "GRILLE" }], keyScope: "all_defined" });
        // Only the first line reaches across the table, and it prints above it.
        drafting.note(ctx, {
          view: sheet, at: at(85, 151), width: units.mm(120), textHeight: units.mm(3), mask,
          text: "VERIFY DUCT CLEARANCE BEFORE INSTALLATION\nA\nB\nC",
        });
        ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sheet), proof: documents.proofSheet(ctx, sheet, { labelsOnly }) });
      }, [DRAFTING_CAD_STANDARDS_FEATURE]);

      expect((await check(false)).proof.findings).toEqual([]);
      const { layout, proof } = await check(true);
      expect(proof.findings).toContainEqual(expect.objectContaining({
        kind: "collision", ids: expect.arrayContaining(layout.items.map(item => item.id)), message: expect.stringContaining("SUPPLY NOTES"),
      }));
    });

    /** An ARCH D sheet's border runs from 12.7 to 596.9 mm down the paper. */
    const listAt = (y: number) =>
      layoutAndProof((ctx) => {
        const sheet = documents.sheet(ctx, { number: "A-301", name: "ELEVATIONS" });
        documents.keynoteList(ctx, sheet, { x: units.mm(500), y: units.mm(y) }, { title: "ELEVATION KEYNOTES", keynotes, keyScope: "all_defined" });
        drafting.note(ctx, { view: sheet, at: { x: units.mm(60), y: units.mm(y) }, width: units.mm(150), text: "MARK | QTY | NOTE\nP1 | 4 | ONE\nP2 | 6 | TWO\nP3 | 8 | THREE" });
        ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sheet), proof: documents.proofSheet(ctx, sheet) });
      });

    it("are flagged in both when they run past the border", async () => {
      const { layout, proof } = await listAt(585);
      expect(layout.outOfBounds.map((o) => o.reason)).toEqual([expect.stringMatching(/^bottom edge/), expect.stringMatching(/^bottom edge/)]);
      expect(proof.counts.note_overhang).toBe(2);
      expect(proof.findings.flatMap((f) => f.ids).sort()).toEqual(layout.outOfBounds.map((o) => o.id).sort());
      expect(proof.findings.map((f) => f.message)).toContainEqual(expect.stringMatching(/^Keynote list "ELEVATION KEYNOTES" on sheet A-301 runs past the bottom /));
    });

    it("pass in both on the sheet", async () => {
      const { layout, proof } = await listAt(300);
      expect(layout.outOfBounds).toEqual([]);
      expect(proof.findings).toEqual([]);
    });
  });

  it("flags the reported frame (top edge 14.39 mm) in both", async () => {
    const { layout, proof } = await plan(14.39);
    expect(layout.drawingArea).toEqual({ xMm: 18.7, yMm: 18.7, widthMm: 777, heightMm: 572.2 });
    expect(layout.outOfBounds).toHaveLength(1);
    expect(layout.outOfBounds[0]!.reason).toMatch(/^top edge/);
    expect(proof.counts.viewport_overhang).toBe(1);
    expect(proof.findings.find((f) => f.kind === "viewport_overhang")?.message).toMatch(/Viewport "Level 1 Plan" on sheet S-101 .* runs past the sheet's drawing area/);
  });

  it("selects finding kinds before the detail limit and retains the full sheet counts", async () => {
    const { proof, bad } = await layoutAndProof((ctx) => {
      const sh = documents.sheet(ctx, { number: "S-612", name: "DETAILS", fields: { client: "W".repeat(120) } });
      const crop = { from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(60), y: units.ft(40) } };
      const v = documents.planView(ctx, { level: "L1", name: "Key Plan", scale: 96, crop });
      documents.place(ctx, sh, v, { x: units.mm(760), y: units.mm(300) }, 96);
      ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sh), proof: documents.proofSheet(ctx, sh) });
      ctx.report("bad", documents.proofSheet(ctx, sh, { kinds: ["viewport_overhang"], maxFindings: 1 }));
    });
    expect(proof.findings.map((f) => f.kind)).toEqual(["title_block_overflow", "viewport_overhang"]);
    expect(bad?.findings).toEqual([proof.findings[1]]);
    expect(bad?.counts).toEqual(proof.counts);
    expect(bad?.totalFindings).toBe(2);
  });

  it("passes the same frame moved inside the drawing area in both", async () => {
    const { layout, proof } = await plan(30);
    expect(layout.outOfBounds).toEqual([]);
    expect(proof.counts.viewport_overhang).toBe(0);
    expect(proof.totalFindings).toBe(0);
  });
});

describe("a sheet rule through printed schedule words", () => {
  const check = (reverse: boolean, cross: boolean, mask = false) =>
    layoutAndProof(ctx => {
      const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
      const sheet = documents.sheet(ctx, { number: "A-501", name: "SCHEDULES" });
      const table = documents.staticTable(ctx, {
        id: "finishes", name: "FINISHES",
        columns: [{ key: "mark", label: "MARK", widthMm: 80 }, { key: "finish", label: "FINISH", widthMm: 80 }],
        rows: [{ mark: "ROOM", finish: "POLISHED" }],
        graphics: { border: "box", textSizeMm: 3, cellPaddingMm: 1.5 },
      });
      documents.place(ctx, sheet, table, at(180, 150));
      const bottom = 150 + documents.printedSize(ctx, table).heightMm / 2;
      const y = bottom - 7.8 / 2; // Mid-height of the last row, with 3 mm capitals.
      drafting.line(ctx, { view: sheet, from: at(90, bottom), to: at(270, bottom) });
      drafting.line(ctx, { view: sheet, from: at(90, bottom - 1), to: at(270, bottom - 1) });
      drafting.line(ctx, { view: sheet, from: at(170, y), to: at(190, y) });
      if (cross) drafting.line(ctx, { id: "rule", view: sheet, from: at(reverse ? 270 : 90, y), to: at(reverse ? 90 : 270, y) });
      if (mask) drafting.region(ctx, { view: sheet, rect: { corner: at(100, y - 2), opposite: at(260, y + 2) }, masking: true });
      ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sheet), proof: documents.proofSheet(ctx, sheet) });
      ctx.report("bad", documents.proofSheet(ctx, sheet, { labelsOnly: true }));
    });

  // The middle 24 mm of a 60 mm word. A narrow mask leaves visible ink on either side.
  const masked = (spans: readonly (readonly [number, number])[], reverse = false) =>
    layoutAndProof(ctx => {
      const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
      const sheet = documents.sheet(ctx, { number: "A-502", name: "SCHEDULES" });
      const table = documents.staticTable(ctx, {
        id: "finishes", name: "FINISHES",
        columns: [{ key: "mark", label: "MARK", align: "center", widthMm: 160 }],
        rows: [{ mark: "MMMMMMMMMMMMMMMM" }],
        graphics: { border: "box", textSizeMm: 3, cellPaddingMm: 1.5 },
      });
      documents.place(ctx, sheet, table, at(180, 150));
      const y = 150 + documents.printedSize(ctx, table).heightMm / 2 - 3.9;
      drafting.line(ctx, { id: "rule", view: sheet, from: at(reverse ? 192 : 168, y), to: at(reverse ? 168 : 192, y) });
      for (const [start, end] of spans) {
        drafting.region(ctx, { view: sheet, rect: { corner: at(start, y - 2), opposite: at(end, y + 2) }, masking: true });
      }
      ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sheet), proof: documents.proofSheet(ctx, sheet) });
      ctx.report("bad", documents.proofSheet(ctx, sheet, { labelsOnly: true }));
    });

  it.each([false, true])("locates the visible schedule crossing beside a masked midpoint (reverse=%s)", async reverse => {
    const { proof, bad } = await masked([[177, 183]], reverse);
    // [168, 177] and [183, 192] remain. Mark the first exposed span, once per cell.
    expect(proof.crowdedLabels).toBe(1);
    expect(proof.findings).toMatchObject([{ kind: "collision", ids: ["rule", "finishes"], at: { x: 172.5 } }]);
    expect(bad?.crowdedLabels).toBe(1);
    expect(bad?.findings).toEqual(proof.findings);
  });

  it("does not flag a submillimetre opening between sheet masks", async () => {
    const { proof, bad } = await masked([[180.4, 194], [166, 179.6]]);
    expect(proof.crowdedLabels).toBe(0);
    expect(proof.findings).toEqual([]);
    expect(bad?.findings).toEqual([]);
  });

  it("flags exactly one visible millimetre and unions overlapping masks", async () => {
    const gap = await masked([[180.5, 194], [166, 179.5]]);
    expect(gap.proof.findings).toMatchObject([{ kind: "collision", at: { x: 180 } }]);
    const covered = await masked([[178, 194], [166, 181]]);
    expect(covered.proof.findings).toEqual([]);
    expect(covered.bad?.findings).toEqual([]);
  });

  it("leaves the table grid, border, padding and empty width of cells clear", async () => {
    const { proof, bad } = await check(false, false);
    expect(proof.findings).toEqual([]);
    expect(bad?.findings).toEqual([]);
  });

  it("ignores a rule where a white sheet mask obscures the row", async () => {
    const { proof, bad } = await check(false, true, true);
    expect(proof.findings).toEqual([]);
    expect(bad?.findings).toEqual([]);
  });

  it.each([false, true])("flags a rule once even when it crosses two cells (reverse=%s)", async reverse => {
    const { proof, bad } = await check(reverse, true);
    expect(proof.findings).toMatchObject([{ kind: "collision", ids: ["rule", "finishes"], message: expect.stringContaining("ROOM") }]);
    expect(proof.crowdedLabels).toBe(2);
    expect(bad?.crowdedLabels).toBe(2);
    expect(bad?.findings).toEqual(proof.findings);
  });
});

describe("a schedule's box takes in its grand total and footer notes", () => {
  const schedules = (gap: number) =>
    layoutAndProof((ctx) => {
      const table = (id: string, name: string) =>
        documents.staticTable(ctx, {
          id,
          name,
          columns: [{ key: "mark", label: "MARK" }, { key: "qty", label: "QTY" }],
          rows: [{ mark: "P1", qty: 4 }, { mark: "P2", qty: 6 }],
          footerNotes: ["1. ALL PILES TO BE TESTED PER THE SPECIFICATION AND THE GEOTECHNICAL REPORT.", "2. QUANTITIES ARE FOR BIDDING ONLY."],
        });
      const a = table("v-piles", "Pile Schedule");
      const b = table("v-caps", "Pile Cap Schedule");
      const sh = documents.sheet(ctx, { id: "sh", number: "S-301", name: "SCHEDULES" });
      const vpA = documents.place(ctx, sh, a, { x: units.mm(200), y: units.mm(150) });
      const first = documents.inspectSheetLayout(ctx, sh).items.find((i) => i.id === vpA)!;
      // The second schedule's top edge `gap` mm under the first one's box (negative: up into it).
      documents.place(ctx, sh, b, { x: units.mm(200), y: units.mm(first.box.yMm + first.box.heightMm + gap + first.box.heightMm / 2) });
      ctx.report("out", { layout: documents.inspectSheetLayout(ctx, sh), proof: documents.proofSheet(ctx, sh) });
    });

  it("footer notes running onto the schedule below: an overlap in inspectSheetLayout and a viewport_overlap in proofSheet", async () => {
    const { layout, proof } = await schedules(-4);
    expect(layout.overlaps).toHaveLength(1);
    expect(proof.counts.viewport_overlap).toBe(1);
    expect(proof.findings.find((f) => f.kind === "viewport_overlap")?.message).toMatch(/"Pile Schedule" and "Pile Cap Schedule" on sheet S-301 overlap by/);
  });

  it("placed clear of it: neither reports anything", async () => {
    const { layout, proof } = await schedules(6);
    expect(layout.overlaps).toEqual([]);
    expect(proof.counts.viewport_overlap).toBe(0);
  });
});

describe("title block fields fit through the kit", () => {
  it("a long project name and title wrap and pass; a value too long for any slot is a title_block_overflow", async () => {
    const out = await layoutAndProof((ctx) => {
      const fields = { project_name: "Multi-Modal Transportation Facility (Parking Garage)" };
      const ok = documents.sheet(ctx, { id: "s-ok", number: "S-601", name: "SCHEDULES - FOUNDATIONS, COLUMNS & PRECAST PIECES", fields });
      const bad = documents.sheet(ctx, { id: "s-bad", number: "S-602", name: "DETAILS", fields: { ...fields, client: "Metropolitan Regional Transit Authority, Capital Programs and Facilities Design Division" } });
      ctx.report("out", { layout: documents.inspectSheetLayout(ctx, ok), proof: documents.proofSheet(ctx, ok) });
      ctx.report("bad", documents.proofSheet(ctx, bad));
    });
    expect(out.proof.totalFindings).toBe(0);
    expect(out.bad?.counts.title_block_overflow).toBe(1);
    expect(out.bad?.findings.map((f) => f.kind)).toEqual(["title_block_overflow"]);
  });
});
