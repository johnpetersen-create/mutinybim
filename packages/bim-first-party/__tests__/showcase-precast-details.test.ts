/**
 * @jest-environment node
 *
 * The Showcase S-504 sheet shows the Structural pack's parametric precast detail
 * components: a DT stem to IT ledge bearing, an HSS column base and a DT flange
 * connector, each drawn from `structural.*` components with stored options.
 */
import { buildSheetSceneFor, buildViewScene, checkDetailView, documentIndex, sceneToSvg, type Sheet } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  PRECAST_COLUMN_BASE_VIEW, PRECAST_DETAILS_SHEET, PRECAST_FLANGE_VIEW, PRECAST_LEDGE_VIEW,
} from "../src/seed/showcase-precast-details";

const model = createShowcaseDemoModel("showcase-precast");
const views = [PRECAST_LEDGE_VIEW, PRECAST_COLUMN_BASE_VIEW, PRECAST_FLANGE_VIEW];

function componentsOf(viewId: string) {
  return (documentIndex(model).itemsByOwner.get(viewId) ?? []).flatMap((it) =>
    !it.deleted && "component" in it && it.component ? [it.component] : []);
}

describe("Showcase S-504 precast connection details", () => {
  it("places the three precast details on S-504 in the Structural group", () => {
    const sheet = model.elements[PRECAST_DETAILS_SHEET] as Sheet | undefined;
    expect(sheet).toMatchObject({ kind: "sheet", number: "S-504", title: "PRECAST CONNECTION DETAILS" });
    expect(JSON.stringify(sheet?.props ?? {})).toContain("Structural");
    const placed = Object.values(model.elements).flatMap((e) =>
      e.kind === "viewport" && !e.deleted && e.sheetId === PRECAST_DETAILS_SHEET ? [e.viewId] : []);
    expect(placed.sort()).toEqual([...views].sort());
  });

  it("draws each detail from structural components with their options stored", () => {
    const ids = new Set(views.flatMap((v) => componentsOf(v).map((c) => c.symbolId)));
    for (const id of [
      "structural.bearing_pad", "structural.embed_plate", "structural.rebar_hook", "structural.strand_pattern",
      "structural.weld_symbol", "structural.base_plate", "structural.anchor_rod", "structural.grout_pad",
      "structural.hss_section", "structural.dt_flange_connector", "structural.sealant_backer_rod",
    ]) expect([id, ids.has(id)]).toEqual([id, true]);
    const weld = componentsOf(PRECAST_LEDGE_VIEW).find((c) => c.symbolId === "structural.weld_symbol");
    expect(weld?.options).toMatchObject({ size: "1/4", fieldWeld: true });
    const base = componentsOf(PRECAST_COLUMN_BASE_VIEW).find((c) => c.symbolId === "structural.weld_symbol");
    expect(base?.options).toMatchObject({ allAround: true });
    const texts = buildViewScene(model, PRECAST_LEDGE_VIEW).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(texts).toEqual(expect.arrayContaining(["1/4", "3"]));
    // The stem bears half an inch above the 12 in. ledge: the zero inch prints, so it can't read as 1'-1".
    expect(texts).toContain(`1'-0 1/2" STEM BRG.`);
  });

  it.each(views)("%s passes the detail check (no overlaps, crossings or clipping)", (viewId) => {
    const report = checkDetailView(model, viewId);
    expect({ textOverlaps: report.textOverlaps, lineCrossings: report.lineCrossings, clippedItems: report.clippedItems }).toEqual({ textOverlaps: [], lineCrossings: [], clippedItems: [] });
    expect(report.clean).toBe(true);
  });

  it("prints S-504 black on white", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, PRECAST_DETAILS_SHEET, { projectName: "Showcase" }), { monochrome: true });
    expect(svg).toContain("PRECAST CONNECTION DETAILS");
    const colours = new Set([...svg.matchAll(/(?:fill|stroke)="(#[0-9a-fA-F]{3,6})"/g)].map((m) => m[1]!.toLowerCase()));
    for (const c of colours) expect([c, /^#([0-9a-f]{2})\1\1$|^#([0-9a-f])\2\2$/.test(c)]).toEqual([c, true]);
  });
});
