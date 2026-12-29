// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `documents.printedSize` tells a script the size a view prints at before it is placed, and the
 * frame it prints in after. A live schematic isn't drawn to a scale: it reports `scale: null` and
 * the same size at any scale asked, and `documents.place` refuses a drawing scale for it in words.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { serverProtocol } from "@permitzip/bim-sync";
import { frameForViewport, type Viewport, type ViewElement } from "@permitzip/bim-kernel";
import { controls, defineScript, documents, runScript, searchReference, sliceModel, units, type PrintedSize } from "../src";

installFirstPartyAddOns();
const showcase = createShowcaseDemoModel("printed-size");

async function runOn(run: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void, model = showcase) {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "printed-size" });
}

describe("documents.printedSize", () => {
  it("reports a placed schematic's printed frame with no scale, and the same size at any scale asked", async () => {
    let placed: PrintedSize | undefined;
    let at8: PrintedSize | undefined;
    let plan48: PrintedSize | undefined;
    let plan96: PrintedSize | undefined;
    const out = await runOn((ctx) => {
      placed = documents.printedSize(ctx, "view-diag-hvac-system");
      at8 = documents.printedSize(ctx, "HVAC System Schematic", 8);
      plan48 = documents.printedSize(ctx, "view-plan-l1", 48);
      plan96 = documents.printedSize(ctx, "view-plan-l1", 96);
      ctx.report("printed sizes", { placed, at8, plan48, plan96 });
    });
    expect(out.kind).not.toBe("error");
    const vp = showcase.elements["vp-diag-hvac-system"] as Viewport;
    const frame = frameForViewport(showcase, vp, showcase.elements["view-diag-hvac-system"] as ViewElement);
    const frameSize = { widthMm: Math.round(frame.size.x * 100) / 100, heightMm: Math.round(frame.size.y * 100) / 100 };
    expect(frameSize.widthMm).toBeGreaterThan(0);
    expect(frameSize.heightMm).toBeGreaterThan(0);
    expect(placed).toMatchObject({ viewId: "view-diag-hvac-system", scale: null, ...frameSize });
    expect(placed?.placed).toEqual({
      viewportId: "vp-diag-hvac-system",
      sheetId: "sheet-m202",
      printBoxes: expect.arrayContaining([placed?.placed?.box]),
      box: { xMm: Math.round((frame.center.x - frame.size.x / 2) * 100) / 100, yMm: Math.round((frame.center.y - frame.size.y / 2) * 100) / 100, ...frameSize },
    });
    expect(at8).toMatchObject({ scale: null, ...frameSize });
    expect(plan48?.scale).toBe(48);
    expect(plan96?.scale).toBe(96);
    expect(plan96!.widthMm).toBeCloseTo(plan48!.widthMm / 2, 0);
  });

  it("fits a placed live diagram to a panel after adding a fan proof, keeping its anchor and scope", async () => {
    await runOn(ctx => {
      const view = "view-m701-controls-schematic";
      documents.setDiagram(ctx, view, { hints: { compact: false } });
      controls.addPoints(ctx, { device: "m701-ef-2", points: [{ name: "Fan proof", type: "BI", sectionId: "fan", tag: "EF2-P", terminal: "IN-99" }] });
      const original = documents.printedSize(ctx, view);
      const panel = { width: units.mm(original.widthMm + 50), height: units.mm(original.heightMm - 1) };
      const result = documents.fitDiagram(ctx, view, panel);
      expect(result.heightMm).toBeLessThan(original.heightMm);
      expect(result.placed?.box.xMm).toBeCloseTo(original.placed!.box.xMm, 1);
      expect(result.placed?.box.yMm).toBeCloseTo(original.placed!.box.yMm, 1);
      expect(documents.fitDiagram(ctx, view, panel)).toEqual(result);
      expect(documents.setDiagram(ctx, view, {}).hints).toMatchObject({ systemScope: "m701-rp-1", compact: true });
      ctx.note({ publicNote: "Fit the live diagram to its panel while keeping the point tags visible." });
      ctx.report("fit", result);
    });
  });

  it("checks both axes, including the title, and leaves an impossible fit alone", async () => {
    await runOn(ctx => {
      const view = "view-m213-unit-a-schematic";
      const before = documents.printedSize(ctx, view);
      const fit = (w: number, h: number) => documents.fitDiagram(ctx, view, { width: units.mm(w), height: units.mm(h) });
      expect(() => fit(20, 900)).toThrow(/compact frame/);
      expect(() => fit(900, 20)).toThrow(/compact frame/);
      expect(documents.printedSize(ctx, view)).toEqual(before);
      const after = fit(before.widthMm - 5, before.heightMm + 50);
      expect(after.widthMm).toBeLessThan(before.widthMm);
      expect(after.placed!.printBoxes.length).toBeGreaterThan(1);
      expect(() => fit(after.widthMm, after.heightMm)).toThrow(/title/);
      ctx.note({ publicNote: "Fit the live diagram to its panel while keeping the point tags visible." });
      ctx.report("fit", after);
    });
  });

  it("keeps the panel at its original anchor when the compact frame would snap back onto paper", async () => {
    // The schematic has shrunk since this wider viewport was placed. Its
    // centre is on paper but only the rightmost edge of the frame still is.
    const view = "view-m213-unit-a-schematic";
    const vp = showcase.elements["vp-m213-unit-a-schematic"] as Viewport;
    const prior = { ...vp, center: { x: 5, y: 110 }, size: { x: 660, y: 140 }, title: "none" as const };
    await runOn(ctx => {
      const before = documents.printedSize(ctx, view);
      expect(before.placed!.box.xMm).toBe(-325);
      expect(() => documents.fitDiagram(ctx, view, { width: units.mm(before.widthMm - 5), height: units.mm(220) })).toThrow(/compact frame/);
      expect(documents.printedSize(ctx, view)).toEqual(before);
      ctx.report("original", before);
    }, { ...showcase, elements: { ...showcase.elements, [prior.id]: prior } });
  });

  it("checks title overhang before rounding the paper dimensions for display", async () => {
    await runOn(ctx => {
      const view = "view-m213-unit-a-schematic";
      documents.setViewportTitle(ctx, "vp-m213-unit-a-schematic", { offset: { x: units.mm(-0.004), y: units.mm(0) } });
      ctx.note({ publicNote: "Check the title against the exact paper coordinates." });
      const before = documents.printedSize(ctx, view);
      expect(() => documents.fitDiagram(ctx, view, { width: units.mm(500), height: units.mm(260) })).toThrow(/title/);
      expect(documents.printedSize(ctx, view)).toEqual(before);
      ctx.report("original", before);
    });
  });

  it("documents.place refuses a drawing scale for a live schematic, naming the size it prints at", async () => {
    await expect(
      runOn((ctx) => {
        const sheet = documents.sheet(ctx, { number: "T-904", name: "Scale refusal" });
        documents.place(ctx, sheet, "view-m213-unit-a-schematic", { x: units.mm(300), y: units.mm(200) }, 8);
      }),
    ).rejects.toThrow(/live diagram: it isn't drawn to a scale, so it can't print at 1 1\/2" = 1'-0"\. It prints at its own size, 12 7\/8" x 5 9\/16"/);
  });

  it("distinguishes a missing sheet read from an unplaced view", async () => {
    const script = defineScript({
      kind: "layout", reads: { ids: ["view-plan-l1", "vp-plan-l1"] }, parameters: {},
      run(ctx) { ctx.report("size", documents.printedSize(ctx, "view-plan-l1")); },
    });
    const slice = sliceModel(showcase, script.manifest.reads, []);
    await expect(runScript(script, { slice, values: {}, scriptHash: "partial-printed-size" }))
      .rejects.toThrow(/vp-plan-l1.*sheet-a101.*reads/);

    await runOn((ctx) => {
      expect(documents.printedSize(ctx, "view-plan-l1").placed).toMatchObject({ viewportId: "vp-plan-l1", sheetId: "sheet-a101" });
      expect(documents.printedSize(ctx, "view-overlap-picks").placed).toBeNull();
      ctx.report("size", documents.printedSize(ctx, "view-plan-l1"));
    });
  });

  it("is found by a search for fitting a schematic to a sheet", () => {
    for (const query of ["fit a schematic to a sheet", "diagram scale", "schematic printed size"]) {
      const hits = searchReference(query, 5).map((h) => h.name);
      expect(hits).toContain("documents.printedSize");
    }
  });
});
