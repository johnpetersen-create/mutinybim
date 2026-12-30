/** @jest-environment node */
import { buildSheetSceneFor, renderFieldBlock, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { createShowcaseDemoModel } from "../src/seed";
import {
  DIAPHRAGM_BLOCK,
  DIAPHRAGM_SHEAR_WALL_SHEET_EL,
  SHEAR_WALL_BLOCK,
  SHOWCASE_DIAPHRAGM_OPTIONS,
  SHOWCASE_SHEAR_WALL_OPTIONS,
  SHOWCASE_SHEAR_WALL_SEGMENTS,
  SHOWCASE_WIND_OPTIONS,
  SHOWCASE_WIND_SURFACES,
  WIND_MWFRS_BLOCK,
  WIND_MWFRS_SHEET_EL,
} from "../src/seed/showcase-lateral-calcs";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-lateral-calcs");
}, 300_000);

function blockOf(m: ModelState, id: string) {
  const item = m.elements[id];
  if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block) throw new Error(`Missing block ${id}.`);
  return item.block;
}
const print = (m: ModelState, sheetId: string) => sceneToSvg(buildSheetSceneFor(m, sheetId, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

describe("S-702 wind MWFRS and S-703 diaphragm & shear wall", () => {
  it("places S-702 and S-703 with synthetic notices and clean sheet proofs", () => {
    expect(model.elements[WIND_MWFRS_SHEET_EL]).toMatchObject({ kind: "sheet", number: "S-702", title: "WIND MWFRS PRESSURES" });
    expect(model.elements[DIAPHRAGM_SHEAR_WALL_SHEET_EL]).toMatchObject({ kind: "sheet", number: "S-703", title: "DIAPHRAGM AND SHEAR WALL" });
    expect(sheetProof(model, WIND_MWFRS_SHEET_EL).findings.filter((f) => ["title_block_overflow", "viewport_overhang", "viewport_overlap"].includes(f.kind))).toEqual([]);
    expect(sheetProof(model, DIAPHRAGM_SHEAR_WALL_SHEET_EL).findings.filter((f) => ["title_block_overflow", "viewport_overhang", "viewport_overlap"].includes(f.kind))).toEqual([]);
    const s702Text = print(model, WIND_MWFRS_SHEET_EL).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(s702Text).toContain("SHOWCASE: WIND MWFRS PRESSURES");
    expect(s702Text).toContain("SYNTHETIC CASE");
    const s703Text = print(model, DIAPHRAGM_SHEAR_WALL_SHEET_EL).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(s703Text).toContain("SHOWCASE: DIAPHRAGM SHEAR");
    expect(s703Text).toContain("SYNTHETIC CASES");
  });

  it("S-702 wind block matches ctx.calc on the same inputs", () => {
    const o = SHOWCASE_WIND_OPTIONS;
    const s = (value: number, source: string) => ({ value, source });
    const run = builtinCalcRegistry().run({
      calc: "struct.asce7_wind_mwfrs_directional",
      inputs: {
        v_mph: s(o.v_mph, o.v_mph_source),
        kd: s(o.kd, o.kd_source),
        kzt: s(o.kzt, o.kzt_source),
        ke: s(o.ke, o.ke_source),
        kh: s(o.kh, o.kh_source),
        g: s(o.g, o.g_source),
        gcpi: s(o.gcpi, o.gcpi_source),
        surfaces: SHOWCASE_WIND_SURFACES.map((x) => ({ ...x })),
      },
    });
    if (!run.ok) throw new Error(run.reason);
    expect(run.run.values.find((v) => v.key === "qh")?.value).toBe(23.7);
    expect(run.run.values.find((v) => v.key === "governing_pressure")?.value).toBe(-19.04);

    const text = renderFieldBlock(model, blockOf(model, WIND_MWFRS_BLOCK)).text;
    expect(text).toContain("23.699");
    expect(text).toContain("-19.04 (+GCpi)");
    expect(text).toContain("17.32 (-GCpi)");
    expect(text).toContain("ASCE 7-22 Table 26.6-1");
  });

  it("S-703 diaphragm and shear wall blocks match ctx.calc on the same inputs", () => {
    const d = SHOWCASE_DIAPHRAGM_OPTIONS;
    const dRun = builtinCalcRegistry().run({
      calc: "struct.diaphragm_shear",
      inputs: {
        w_plf: d.w_plf,
        span_ft: d.span_ft,
        depth_ft: d.depth_ft,
        v_cap_plf: { value: d.v_cap_plf, source: d.v_cap_plf_source },
        chord_cap_kip: { value: d.chord_cap_kip, source: d.chord_cap_kip_source },
        load_basis: d.load_basis,
      },
    });
    if (!dRun.ok) throw new Error(dRun.reason);
    expect(dRun.run.values.find((v) => v.key === "unit_shear")?.value).toBe(400);
    expect(dRun.run.values.find((v) => v.key === "chord_force")?.value).toBe(6);

    const dText = renderFieldBlock(model, blockOf(model, DIAPHRAGM_BLOCK)).text;
    expect(dText).toContain("400");
    expect(dText).toContain("0.800");
    expect(dText).toContain("0.600");

    const sw = SHOWCASE_SHEAR_WALL_OPTIONS;
    const swRun = builtinCalcRegistry().run({
      calc: "struct.shear_wall_unit_shear",
      inputs: {
        story_shear_kip: sw.story_shear_kip,
        dead_load_factor: { value: sw.dead_load_factor, source: sw.dead_load_factor_source },
        unit_shear_cap_plf: { value: sw.unit_shear_cap_plf, source: sw.unit_shear_cap_plf_source },
        hold_down_cap_kip: { value: sw.hold_down_cap_kip, source: sw.hold_down_cap_kip_source },
        load_basis: sw.load_basis,
        segments: SHOWCASE_SHEAR_WALL_SEGMENTS.map((x) => ({ ...x })),
      },
    });
    if (!swRun.ok) throw new Error(swRun.reason);
    expect(swRun.run.values.find((v) => v.key === "unit_shear")?.value).toBe(500);
    expect(swRun.run.values.find((v) => v.key === "max_hold_down_tension")?.value).toBe(3.8);

    const swText = renderFieldBlock(model, blockOf(model, SHEAR_WALL_BLOCK)).text;
    expect(swText).toContain("500");
    expect(swText).toContain("3.80");
    expect(swText).toContain("2.60");
    expect(swText).toContain("0.833");
    expect(swText).toContain("0.760");
  });
});
