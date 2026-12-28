import { requireStructuralRule, resolveStructuralEdition, STRUCTURAL_CODE_EDITIONS } from "../src/packs/structural/editions";

describe("Structural edition resolution", () => {
  it("catalogues independently selected editions", () => {
    expect(STRUCTURAL_CODE_EDITIONS.ibc).toEqual(["2018", "2021", "2024"]);
    expect(STRUCTURAL_CODE_EDITIONS.asce7).toEqual(["2016", "2022"]);
    expect(STRUCTURAL_CODE_EDITIONS.aisc360).toEqual(["2016", "2022"]);
    expect(STRUCTURAL_CODE_EDITIONS.nds).toEqual(["2018", "2024"]);
    expect(STRUCTURAL_CODE_EDITIONS.sdpws).toEqual(["2015", "2021"]);
    expect(STRUCTURAL_CODE_EDITIONS.irc).toEqual(["2018", "2021", "2024"]);
    expect(STRUCTURAL_CODE_EDITIONS.aisi_s100).toEqual(["2012", "2016", "2024"]);
    expect(STRUCTURAL_CODE_EDITIONS.aisi_s240).toEqual(["2015", "2020"]);
    expect(STRUCTURAL_CODE_EDITIONS.tms402).toEqual(["2013", "2016", "2022"]);
    expect(STRUCTURAL_CODE_EDITIONS.aisi_s400).toEqual(["2015", "2020"]);
  });
  it("resolves NDS 2018 and 2024 only, by the NDS instrument, and implements no wood rule by recording it", () => {
    const nds2018 = resolveStructuralEdition("nds", { instrument: "NDS", edition: "2018", confirmed: true, sourceReference: "Synthetic project adoption" });
    expect(nds2018).toEqual({ ok: true, family: "nds", edition: "2018", instrument: "NDS", source: "Synthetic project adoption" });
    expect(resolveStructuralEdition("nds", { instrument: "NDS", edition: "2024", confirmed: true, sourceReference: "Synthetic project adoption" }).ok).toBe(true);
    expect(resolveStructuralEdition("nds", { instrument: "NDS", edition: "2015", confirmed: true, sourceReference: "test" }).ok).toBe(false);
    expect(resolveStructuralEdition("nds", { instrument: "ACI 318", edition: "2018", confirmed: true, sourceReference: "test" }).ok).toBe(false);
    expect(requireStructuralRule(nds2018, "column_stability").ok).toBe(false);
  });
  it("records SDPWS and the IRC by edition, and one edition's rule never stands for another's", () => {
    const sdpws = (edition: string) => resolveStructuralEdition("sdpws", { instrument: "SDPWS", edition, confirmed: true, sourceReference: "Synthetic project adoption" });
    expect([sdpws("2015").ok, sdpws("2021").ok, sdpws("2008").ok]).toEqual([true, true, false]);
    const rule = [{ family: "sdpws", edition: "2021", rule: "shear_wall" }] as const;
    expect([requireStructuralRule(sdpws("2021"), "shear_wall", rule).ok, requireStructuralRule(sdpws("2015"), "shear_wall", rule).ok]).toEqual([true, false]);
    expect(resolveStructuralEdition("irc", { instrument: "IBC", edition: "2021", confirmed: true, sourceReference: "Synthetic project adoption" }).ok).toBe(false);
  });
  it("resolves only a confirmed sourced exact edition", () => {
    expect(resolveStructuralEdition("asce7", { instrument: "ASCE 7", edition: "2016", confirmed: true, sourceReference: "Synthetic project adoption" })).toEqual({ ok: true, family: "asce7", edition: "2016", instrument: "ASCE 7", source: "Synthetic project adoption" });
    expect(resolveStructuralEdition("asce7", { instrument: "ASCE 7", edition: "2022", confirmed: false, sourceReference: "draft" }).ok).toBe(false);
    expect(resolveStructuralEdition("asce7", { instrument: "ASCE 7", edition: "2028", confirmed: true, sourceReference: "test" }).ok).toBe(false);
    expect(resolveStructuralEdition("aisc360", { instrument: "ASCE 7", edition: "2022", confirmed: true, sourceReference: "test" }).ok).toBe(false);
    expect(resolveStructuralEdition("ibc", null).ok).toBe(false);
  });
  it("does not confuse edition recording with a verified rule implementation", () => {
    const edition = resolveStructuralEdition("asce7", { instrument: "ASCE 7", edition: "2022", confirmed: true, sourceReference: "Synthetic record" });
    expect(requireStructuralRule(edition, "snow_load").ok).toBe(false);
    expect(requireStructuralRule(edition, "snow_load", [{ family: "asce7", edition: "2016", rule: "snow_load" }]).ok).toBe(false);
    expect(requireStructuralRule(edition, "snow_load", [{ family: "asce7", edition: "2022", rule: "snow_load" }]).ok).toBe(true);
  });
});
