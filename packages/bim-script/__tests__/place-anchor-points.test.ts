/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, documents, routes, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

async function place(anchorPoints?: { supportIds?: string[] }, state: "linked" | "unlinked" | "planned" = "linked") {
  const rev = { version: 1, authoredRev: {} };
  const props = { level: "Level 1", ...(anchorPoints && { anchorPoints }) };
  const model: ModelState = {
    modelId: "anchor-selection", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [],
    elements: {
      sheet: { ...rev, id: asElementId("sheet"), kind: "sheet", number: "M-1", title: "Supports", viewIds: [] },
      plan: { ...rev, id: asElementId("plan"), kind: "view", viewType: "ceiling_plan", name: "Supports", props, cropMin: { x: 0, y: 0 }, cropMax: { x: 5000, y: 5000 } },
      h1: {
        ...rev, id: asElementId("h1"), kind: "part", mark: "H1", typeId: asElementId("hanger"), values: {},
        levelId: asElementId("L1"), position: { x: 500, y: 500 }, offsetMm: 2800, rotationDeg: 0,
        ...(state === "linked" && { supportedRunId: asElementId("run") }),
        ...(state === "planned" && { planned: {} }),
      },
    },
  };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      routes.placeAnchorPoints(ctx, { support: "h1", sheet: "sheet", view: "plan", at: { x: units.mm(40), y: units.mm(40) } });
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:anchor-selection" });
  if (out.kind !== "edits") throw new Error("Expected anchor edits");
  return out.batches.flatMap((b) => b.commands);
}

describe("routes.placeAnchorPoints", () => {
  it("adds only the block when the plan already follows all visible run supports", async () => {
    expect(await place({})).toMatchObject([{ type: "add_field_block", block: { subjectId: "h1" } }]);
  });

  it("refuses to narrow an all-support plan to ring an unlinked part", async () => {
    await expect(place({}, "unlinked")).rejects.toThrow(/routes.setSupport.*omit view/);
  });

  it("refuses planned parts before adding an empty block", async () => {
    await expect(place(undefined, "planned")).rejects.toThrow(/h1 is not a placed part/);
  });

  it("starts an explicit selection when off and merges existing IDs once in order", async () => {
    expect((await place(undefined, "unlinked"))[1]).toMatchObject({ type: "set_view_properties", props: { anchorPoints: { supportIds: ["h1"] } } });
    expect((await place({ supportIds: ["h2", "h2"] }))[1]).toMatchObject({ type: "set_view_properties", props: { anchorPoints: { supportIds: ["h1", "h2"] } } });
  });

  it("carries anchor type, embedment Measure, slab cover flag, spacing check, and layout export through the kit", async () => {
    const empty: ModelState = { modelId: "anchor-kit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const setupScript = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const l1 = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
        const l2 = building.level(ctx, { name: "Level 2", elevation: units.ft(12) });
        const p = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
        building.floor(ctx, { level: l2, points: [p(-2, -2), p(42, -2), p(42, 10), p(-2, 10)], thickness: units.in(6) });
        const pipe = routes.along(ctx, {
          id: "cw", level: l1, domain: "pipe", size: routes.pipe(units.in(4), "copper"),
          system: { id: "cw-sys", kind: "domestic_cold_water", name: "CW" }, height: units.ft(9),
          points: [p(0, 4), p(30, 4)],
        });
        const h1 = routes.placeHanger(ctx, { segment: pipe.segment(1), at: units.ft(4), rods: "to_structure", mark: "H-1", id: "h1" });
        routes.placeHanger(ctx, { segment: pipe.segment(1), at: units.ft(18), rods: "to_structure", mark: "H-2", id: "h2" });
        routes.placeHanger(ctx, { segment: pipe.segment(1), at: units.ft(26), rods: "to_structure", mark: "H-3", id: "h3" });
        // A second pipe with no hangers: maxSpacing can't check it, so the read has to say so.
        routes.along(ctx, {
          id: "bare", level: l1, domain: "pipe", size: routes.pipe(units.in(4), "copper"),
          system: { id: "cw-sys", kind: "domestic_cold_water", name: "CW" }, height: units.ft(9),
          points: [p(0, 8), p(30, 8)],
        });
        // Set anchor_type and anchor_embedment on the pinned builtin clevis type.
        ctx.edit({ type: "set_parameters", id: h1.typeId, scope: "type", values: { anchor_type: '1/2" wedge anchor', anchor_embedment: 127 } });
        ctx.edit({ type: "set_site_crs", crs: { crsCode: "EPSG:25832", linearUnit: "m" } });
        ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 500_000_000, northSouth: 5_400_000_000, elevation: 42_000 } });
      },
    });
    const features = serverProtocol().features;
    const setupOut = await withUpgradePolicy(() => true, () => runScript(setupScript, { slice: sliceModel(empty, setupScript.manifest.reads, [], features), values: {}, scriptHash: "sha256:anchor-kit-setup" }));
    if (setupOut.kind !== "edits") throw new Error("Expected setup edits");
    let model = empty;
    for (const batch of setupOut.batches) {
      for (const cmd of batch.commands) {
        const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd as Command));
        if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
        model = res.model;
      }
    }

    const inspectScript = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const set = routes.anchorPoints(ctx, {
          levels: ["Level 1"],
          minSlabCover: units.in(2), // 6 in. slab - 5 in. (127 mm) embedment = 1 in. remaining < 2 in.
          maxSpacing: units.ft(10),
        });
        ctx.report("points", set.points.map((pt) => ({
          id: pt.id,
          anchorType: pt.anchorType,
          embedmentMm: pt.embedmentMm,
          embedmentIn: pt.embedment ? Math.round(units.in_(pt.embedment, "in") * 100) / 100 : null,
          flags: pt.flags,
          hasWarning: Boolean(pt.embedmentWarning),
        })));
        ctx.report("spacing", set.runSpacing.map((r) => ({
          segmentId: r.segmentId,
          supportCount: r.supportCount,
          maxGapMm: r.maxGapMm,
          overKinds: r.overMaxSpacing.map((f) => [f.kind, f.supportIds]),
        })));
        ctx.report("notChecked", set.runsNotChecked);
        const lp = documents.layoutPoints(ctx, { level: "Level 1", include: ["anchors"] });
        ctx.report("layoutPoints", lp.points.map((r) => ({ name: r.name, anchorType: r.anchorType, embedmentMm: r.embedmentMm })));
        documents.exportModel(ctx, { format: "layout-points-csv", points: lp, fileName: "anchors.csv" });
        const sheet = documents.sheet(ctx, { number: "M-ANCHOR", name: "ANCHOR CHECK" });
        routes.placeAnchorPoints(ctx, { support: "h1", sheet, minSlabCover: units.in(2), at: { x: units.mm(40), y: units.mm(40) } });
      },
    });
    const out = await withUpgradePolicy(() => true, () => runScript(inspectScript, { slice: sliceModel(model, inspectScript.manifest.reads, [], features), values: {}, scriptHash: "sha256:anchor-kit-read" }));
    if (out.kind !== "edits") throw new Error("Expected edits + reports");
    const reports = Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value]));
    expect(reports.points).toEqual([
      { id: "h1#1", anchorType: '1/2" wedge anchor', embedmentMm: 127, embedmentIn: 5, flags: ["over_embedment"], hasWarning: true },
      { id: "h2#1", anchorType: '1/2" wedge anchor', embedmentMm: 127, embedmentIn: 5, flags: ["over_embedment"], hasWarning: true },
      { id: "h3#1", anchorType: '1/2" wedge anchor', embedmentMm: 127, embedmentIn: 5, flags: ["over_embedment"], hasWarning: true },
    ]);
    expect(reports.spacing).toEqual([
      { segmentId: "cw-s1", supportCount: 3, maxGapMm: 4267.2, overKinds: [["between_supports", ["h1", "h2"]]] },
    ]);
    expect(reports.notChecked).toEqual({ count: 1, runIds: ["bare-s1"] });
    expect(reports.layoutPoints).toEqual([
      { name: "H-1-A1", anchorType: '1/2" wedge anchor', embedmentMm: 127 },
      { name: "H-2-A1", anchorType: '1/2" wedge anchor', embedmentMm: 127 },
      { name: "H-3-A1", anchorType: '1/2" wedge anchor', embedmentMm: 127 },
    ]);
    expect(out.exports?.[0]?.points?.[0]).toMatchObject({ name: "H-1-A1", code: "anchor", anchorType: '1/2" wedge anchor', embedmentMm: 127 });
    const blockCmd = out.batches.flatMap((b) => b.commands).find((c) => c.type === "add_field_block");
    expect(blockCmd).toMatchObject({ block: { template: expect.stringContaining(".coverMm50_8") } });

    // Refuses non-positive spacing and negative cover cleanly.
    for (const badOpts of [
      { maxSpacing: units.ft(0) },
      { maxSpacing: units.mm(-10) },
      { maxEndDistance: units.in(0) },
      { minSlabCover: units.mm(-5) },
      { maxSpacingByRun: { "cw-s1": units.ft(0) } },
    ]) {
      const bad = defineScript({
        kind: "layout", reads: { all: true }, parameters: {},
        run(ctx) { routes.anchorPoints(ctx, badOpts); },
      });
      await expect(withUpgradePolicy(() => true, () => runScript(bad, { slice: sliceModel(model, bad.manifest.reads, [], features), values: {}, scriptHash: "sha256:anchor-kit-bad" }))).rejects.toThrow(/greater than zero|zero or more/);
    }
  });
});
