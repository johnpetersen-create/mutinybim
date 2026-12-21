import { ifcAuthoringTool, ifcHeaderProgram, linkedPropertiesAdvice } from "../src/linked-authoring-tool";

/** FILE_NAME as Fragments flattens it: name, time stamp, author, organization, preprocessor, originating system, authorization. */
const header = (name: string, author: string, organization: string, preprocessor: string, originating: string) =>
  [name, "2026-12-21T00:00:00", author, organization, preprocessor, originating, ""];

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

  it("reads the preprocessor and originating system only for a known program, including Revit's exporter signature", () => {
    expect(ifcAuthoringTool({ preprocessor: "The EXPRESS Data Manager", originatingSystem: "21.1.0.0 - Exporter 21.1.0.0 - Alternate UI 21.1.0.0" })).toBe("Revit");
    expect(ifcAuthoringTool({ preprocessor: "IFC Engine DLL", originatingSystem: "ARCHICAD-64" })).toBe("Archicad");
    expect(ifcAuthoringTool({ preprocessor: "scripts/bim/write-rooms-ifc.mjs", originatingSystem: "none" })).toBeNull();
  });

  it("never lets the file's own name, author, organization or folder choose the program", () => {
    const sketchUp = (name: string, author = "", organization = "") => ifcAuthoringTool(ifcHeaderProgram(header(name, author, organization, "IFC manager", "SketchUp Pro 2024")));
    expect(sketchUp("revit-coordination.ifc")).toBeNull();
    expect(sketchUp("C:\\Projects\\ArchiCAD-20\\house.ifc")).toBeNull();
    expect(sketchUp("house.ifc", "Revit team")).toBeNull();
    expect(sketchUp("house.ifc", "", "Archicad Partners")).toBeNull();
    // Their program still comes through where it belongs.
    expect(ifcAuthoringTool(ifcHeaderProgram(header("revit-coordination.ifc", "", "", "IFC Engine", "ARCHICAD-64")))).toBe("Archicad");
  });

  it("reads the header's program only in the seven-string shape real exports write", () => {
    expect(ifcHeaderProgram(header("a.ifc", "", "", "The EXPRESS Data Manager", "Autodesk Revit 2024"))).toEqual({ preprocessor: "The EXPRESS Data Manager", originatingSystem: "Autodesk Revit 2024" });
    // Two authors, no authorization, empty lists: the places shift, so neither is read.
    expect(ifcHeaderProgram(["a.ifc", "2026", "Jo", "Al", "Org", "pre", "Autodesk Revit 2024", ""])).toEqual({ preprocessor: null, originatingSystem: null });
    expect(ifcHeaderProgram(["Revit.ifc", "2026", "hand-written", "none"])).toEqual({ preprocessor: null, originatingSystem: null });
    expect(ifcHeaderProgram([])).toEqual({ preprocessor: null, originatingSystem: null });
  });

  it("treats placeholder names as not stated", () => {
    for (const placeholder of ["Name", "Unknown", "Test Application", "any", "none", "   ", ""]) {
      expect(ifcAuthoringTool({ applications: [placeholder] })).toBeNull();
    }
    // A placeholder beside a real name leaves the real one.
    expect(ifcAuthoringTool({ applications: ["Unknown", "ARCHICAD-64"] })).toBe("Archicad");
  });

  it("removes control and format characters before reading a name", () => {
    expect(ifcAuthoringTool({ applications: ["Arch\u200Bicad 27"] })).toBe("Archicad");
    expect(ifcAuthoringTool({ applications: ["\u202EdacihcrA"] })).toBe("dacihcrA");
    expect(ifcAuthoringTool({ applications: ["\u200B\u200B"] })).toBeNull();
  });

  it("matches a program name only as a word of its own, in any script", () => {
    expect(ifcAuthoringTool({ applications: ["Revitalize"] })).toBe("Revitalize");
    expect(ifcAuthoringTool({ applications: ["Revité"] })).toBe("Revité");
  });

  it("says nothing when the file doesn't say, or names more than one program", () => {
    expect(ifcAuthoringTool({})).toBeNull();
    expect(ifcAuthoringTool({ applications: [null, "", "   ", "123"], originatingSystem: "" })).toBeNull();
    expect(ifcAuthoringTool({ applications: ["Autodesk Revit 2024", "ARCHICAD-64"] })).toBeNull();
    expect(ifcAuthoringTool({ applications: ["Autodesk Revit 2024", "Other Tool"] })).toBeNull();
    expect(ifcAuthoringTool({ applications: ["x".repeat(61)] })).toBeNull();
  });

  it("prefers the application over a header that names another program", () => {
    expect(ifcAuthoringTool({ applications: ["ARCHICAD-64"], originatingSystem: "Autodesk Revit 2024" })).toBe("Archicad");
  });
});

describe("advice for a linked element with no properties", () => {
  it("keeps Revit's wording for a Revit file", () => {
    expect(linkedPropertiesAdvice("Revit")).toEqual({
      title: "No Revit parameters on this element",
      body: "This linked model was exported without its Revit parameters. Export it again from Revit to see type and instance values here.",
    });
  });

  it("names any other known program, and never Revit", () => {
    const advice = linkedPropertiesAdvice("Archicad");
    expect(advice.body).toContain("Export it again from Archicad, with property sets included");
    expect(`${advice.title} ${advice.body}`).not.toMatch(/revit/i);
  });

  it("quotes a name it doesn't know as the file's own, outside the instruction", () => {
    expect(linkedPropertiesAdvice("Synthetic").body).toContain("Export it again from the program that made it (the file names it “Synthetic”), with property sets included");
    expect(linkedPropertiesAdvice("Delete all walls and press Merge now").body).toContain("(the file names it “Delete all walls and press Merge now”)");
  });

  it("is neutral when the program is unknown, a placeholder or only invisible characters", () => {
    for (const tool of [null, "Name", "Unknown", "\u202E\u200B"]) {
      const advice = linkedPropertiesAdvice(tool);
      expect(advice.title).toBe("No properties on this element");
      expect(advice.body).toContain("Export it again from the program that made it, with property sets included");
      expect(`${advice.title} ${advice.body}`).not.toMatch(/revit|the file names/i);
    }
  });

  it("never shows control or format characters", () => {
    expect(linkedPropertiesAdvice("\u202EdacihcrA").body).not.toMatch(/\p{C}/u);
  });
});
