/** @jest-environment node */

import { codesOfRecord, elementsOfKind, readRecordedCode } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

describe("Showcase Structural Code of Record", () => {
  it("demonstrates independent, provenance-bearing example records without implying real adoption", () => {
    const model = createShowcaseDemoModel("structural-code-of-record-showcase");
    const codes = codesOfRecord(model.elements);
    const structural = codes.filter((code) => code.discipline.startsWith("structural"));
    expect(structural).toHaveLength(10);
    expect(structural.find((code) => code.discipline === "structural")).toMatchObject({ instrument: "IBC", edition: "2024" });
    expect(structural.find((code) => code.discipline === "structural.asce7")).toMatchObject({ instrument: "ASCE 7", edition: "2022" });
    expect(structural.find((code) => code.discipline === "structural.aisc360")).toMatchObject({ instrument: "AISC 360", edition: "2022" });
    expect(structural.find((code) => code.discipline === "structural.aci318")).toMatchObject({ instrument: "ACI 318", edition: "2019" });
    expect(structural.find((code) => code.discipline === "structural.nds")).toMatchObject({ instrument: "NDS", edition: "2018" });
    expect(structural.find((code) => code.discipline === "structural.sdpws")).toMatchObject({ instrument: "SDPWS", edition: "2021" });
    expect(structural.find((code) => code.discipline === "structural.irc")).toMatchObject({ instrument: "IRC", edition: "2021" });

    for (const discipline of ["structural", "structural.asce7", "structural.aisc360", "structural.aci318", "structural.nds", "structural.sdpws", "structural.irc", "structural.aisi_s100", "structural.aisi_s240", "structural.tms402"]) {
      expect(readRecordedCode(model.elements, discipline)?.code?.discipline).toBe(discipline);
    }
    const sampleStructuralRecord = elementsOfKind(model.elements, "determination").find((record) => record.determination.key === "code_of_record.structural.aisc360");
    expect(sampleStructuralRecord?.determination.inputs).toContainEqual({
      key: "source_reference",
      value: "Synthetic Showcase Data Hall Code Study record; illustrative only",
    });
    expect(sampleStructuralRecord?.determination.reasoning).toContain("not a verified adoption record");
  });
});
