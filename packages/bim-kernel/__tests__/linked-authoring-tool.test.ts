import { ifcAuthoringTool, linkedPropertiesAdvice } from "../src/linked-authoring-tool";

describe("which program wrote a linked IFC file", () => {
  it("names a known program by its usual name, from the file's IfcApplication", () => {
    expect(ifcAuthoringTool({ applications: ["Autodesk Revit 2024 (ENU)"] })).toBe("Revit");
    expect(ifcAuthoringTool({ applications: ["ARCHICAD-64"] })).toBe("Archicad");
    expect(ifcAuthoringTool({ applications: ["Tekla Structures"] })).toBe("Tekla Structures");
    expect(ifcAuthoringTool({ applications: ["Autodesk Revit 2023", "Autodesk Revit 2024 (ENU)"] })).toBe("Revit");
  });

  it("names a program it doesn't know as the file names it", () => {
    expect(ifcAuthoringTool({ applications: ["  Synthetic  "] })).toBe("Synthetic");
  });

  it("reads the header only for a known program, including Revit's exporter signature", () => {
    expect(ifcAuthoringTool({ header: ["a.ifc", "2026-01-01T00:00:00", "The EXPRESS Data Manager", "21.1.0.0 - Exporter 21.1.0.0 - Alternate UI 21.1.0.0", ""] })).toBe("Revit");
    expect(ifcAuthoringTool({ header: ["a.ifc", "IFC Engine DLL", "ARCHICAD-64"] })).toBe("Archicad");
    // A header names the file, its author and the like; unknown strings never become a program.
    expect(ifcAuthoringTool({ header: ["rooms.ifc", "Synthetic", "scripts/bim/write-rooms-ifc.mjs", "none"] })).toBeNull();
  });

  it("says nothing when the file doesn't say, or names more than one program", () => {
    expect(ifcAuthoringTool({})).toBeNull();
    expect(ifcAuthoringTool({ applications: [null, "", "   ", "123"], header: ["", "2026"] })).toBeNull();
    expect(ifcAuthoringTool({ applications: ["Autodesk Revit 2024", "ARCHICAD-64"] })).toBeNull();
    expect(ifcAuthoringTool({ applications: ["Autodesk Revit 2024", "Other Tool"] })).toBeNull();
    expect(ifcAuthoringTool({ applications: ["x".repeat(61)] })).toBeNull();
  });

  it("prefers the application over a header that names another program", () => {
    expect(ifcAuthoringTool({ applications: ["ARCHICAD-64"], header: ["Autodesk Revit 2024"] })).toBe("Archicad");
  });
});

describe("advice for a linked element with no properties", () => {
  it("keeps Revit's wording for a Revit file", () => {
    expect(linkedPropertiesAdvice("Revit")).toEqual({
      title: "No Revit parameters on this element",
      body: "This linked model was exported without its Revit parameters. Export it again from Revit to see type and instance values here.",
    });
  });

  it("names any other program, and never Revit", () => {
    const advice = linkedPropertiesAdvice("Archicad");
    expect(advice.body).toContain("Export it again from Archicad, with property sets included");
    expect(`${advice.title} ${advice.body}`).not.toMatch(/revit/i);
  });

  it("is neutral when the program is unknown", () => {
    const advice = linkedPropertiesAdvice(null);
    expect(advice.title).toBe("No properties on this element");
    expect(advice.body).toContain("Export it again from the program that made it");
    expect(`${advice.title} ${advice.body}`).not.toMatch(/revit/i);
  });
});
