/** @jest-environment node */
import { buildSheetSceneFor, renderFieldBlock, sceneToSvg, type ModelState } from "@permitzip/bim-kernel";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { createShowcaseDemoModel } from "../src/seed";
import { SEISMIC_BLOCK, SEISMIC_OPTIONS, SEISMIC_SHEET } from "../src/seed/showcase-seismic-base-shear";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-seismic-base-shear");
}, 300_000);

function blockOf(m: ModelState) {
  const item = m.elements[SEISMIC_BLOCK];
  if (item?.kind !== "drawing_item" || item.shape !== "field_block" || !item.block) throw new Error("Missing the S-701 block.");
  return item.block;
}
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, SEISMIC_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

describe("S-701 seismic base shear", () => {
  it("is one sheet with the note and the live block, labelled synthetic", () => {
    expect(model.elements[SEISMIC_SHEET]).toMatchObject({ kind: "sheet", number: "S-701", title: "SEISMIC BASE SHEAR (ASCE 7-22 ELF)" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "S-701")).toHaveLength(1);
    // Read the whole note across the line breaks introduced by wider capitals.
    const text = print(model).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const words of ["SHOWCASE: SEISMIC BASE SHEAR", "SYNTHETIC CASE", "no building drawn in this model", "seismic-base-shear example"]) expect(text).toContain(words.toUpperCase());
  });

  it("prints the same base shear as ctx.calc on the block's inputs, with the limit that sets Cs and each source", () => {
    // Hand check: Ta = 0.028 x 100^0.8 = 0.028 x 39.811 = 1.1147 s. Cs = SDS/(R/Ie) = 0.125; upper limit
    // SD1/(T R/Ie) = 0.6/(1.1147 x 8) = 0.0672827 governs (above the 0.044 minimum). V = 0.0672827 x 6,000 = 403.70 kip.
    const o = SEISMIC_OPTIONS;
    const given = (value: number, source: string) => ({ value, source });
    const run = builtinCalcRegistry().run({
      calc: "struct.asce7_seismic_base_shear",
      inputs: { sds_g: given(o.sds_g, o.sds_g_source), sd1_g: given(o.sd1_g, o.sd1_g_source), s1_g: given(o.s1_g, o.s1_g_source), tl_s: given(o.tl_s, o.tl_s_source), r: given(o.r, o.r_source), ie: given(o.ie, o.ie_source), ct: given(o.ct, o.ct_source), x: given(o.x, o.x_source), hn_ft: o.hn_ft, w_kip: o.w_kip },
    });
    if (!run.ok) throw new Error(run.reason);
    expect(run.run.values.find((v) => v.key === "base_shear")?.value).toBe(403.7);
    expect(run.run.values.find((v) => v.key === "cs_governs")?.value).toBe("Eq. 12.8-4");

    const text = renderFieldBlock(model, blockOf(model)).text;
    // The printed operands give 0.0672827 x 6,000 = 403.6962 kip (403.696 on the sheet),
    // which agrees with the calc's 403.70 kip to its 2 places.
    expect(text).toContain("403.696");
    expect(text).toContain("SETS Cs");
    expect(text).toContain("Eq. 12.8-4");
    expect(text).toContain("ASCE 7-22 Table 12.2-1, steel special moment frame (example value)");
    expect(text).toContain("not applicable (S1 below 0.6g)");
    expect(text.toLowerCase()).not.toContain("licensed");
  });

  it("can be checked by hand from its own printed lines (the review on #3684)", () => {
    const lines = renderFieldBlock(model, blockOf(model)).text.split("\n").map((l) => l.split(" | "));
    const row = (label: string) => {
      const r = lines.find((l) => l[0] === label);
      if (!r) throw new Error(`no ${label} row`);
      return r;
    };
    // The Value and How columns both show enough of Cs to check V.
    const cs = Number(/Cs = ([0-9.]+)$/.exec(row("Seismic response coefficient Cs")[3] ?? "")?.[1]);
    const w = Number((row("Effective seismic weight W")[1] ?? "").replace(/,/g, ""));
    const v = Number((row("V = Cs x W")[1] ?? "").replace(/,/g, ""));
    expect(cs).toBe(0.0672827);
    expect(Number(row("Seismic response coefficient Cs")[1])).toBe(cs);
    expect(w).toBe(6000);
    expect(Math.abs(cs * w - v)).toBeLessThan(0.0005);
    // Ta is printed with its equation, and the Cs row says which Method 2 equation set it.
    expect(row("Approximate period Ta")[3]).toBe("Eq. 12.8-8: Ct x hn^x = 0.028 x 100^0.8 = 1.1147 s");
    expect(row("Seismic response coefficient Cs")[3]).toBe("Method 2, Eq. 12.8-4 sets it: Cs = 0.0672827");
    const text = lines.map((l) => l.join(" | ")).join("\n");
    expect(text).toContain("Method 2 of ASCE 7-22 12.8.1.1");
    expect(text).not.toContain("Ss limit");
  });
});

