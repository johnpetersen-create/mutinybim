/**
 * @jest-environment node
 *
 * Issue #1120 Item 6: documents.diagram and documents.setDiagram validate
 * hints keys via assertKnownOptions, and bim_script_reference documents every
 * hint named by the apply summary (`orientation`, `hidden`, `roots`) alongside
 * the plumbing riser hints (`systemKinds`, `pipeLabels`, `showCapacity`,
 * `highlightCriticalPath`, `compact`, `maxWidthMm`).
 */
import * as kit from "../src";

const dummyCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as kit.ScriptContext;

describe("Issue #1120 Item 6 — diagram hints validation & script reference parity", () => {
  it("documents.diagram refuses unknown top-level and unknown hints keys with closest suggestions", () => {
    expect(() =>
      kit.documents.diagram(dummyCtx, {
        name: "Riser",
        kind: "plumbing_riser",
        hints: { maxWidth: 700 } as never,
      }),
    ).toThrow(/"maxWidth".*"maxWidthMm"/);

    expect(() =>
      kit.documents.diagram(dummyCtx, {
        name: "Riser",
        kind: "plumbing_riser",
        hints: { root: ["CD-01"] } as never,
      }),
    ).toThrow(/"root".*"roots"/);
  });

  it("documents.setDiagram refuses unknown hints keys before reading the model", () => {
    expect(() =>
      kit.documents.setDiagram(dummyCtx, "view-1", {
        hints: { systemKind: ["condensate"] } as never,
      }),
    ).toThrow(/"systemKind".*"systemKinds"/);
  });

  it("bim_script_reference documents every apply-summary and plumbing riser hint on documents.diagram and documents.setDiagram", () => {
    const diagram = kit.referenceTopic("documents.diagram");
    const setDiagram = kit.referenceTopic("documents.setDiagram");
    expect(diagram?.kind).toBe("function");
    expect(setDiagram?.kind).toBe("function");
    if (diagram?.kind !== "function" || setDiagram?.kind !== "function") throw new Error("expected function topics");

    const requiredHints = [
      "orientation",
      "hidden",
      "roots",
      "systemKinds",
      "pipeLabels",
      "showCapacity",
      "highlightCriticalPath",
      "compact",
      "maxWidthMm",
    ];
    for (const hint of requiredHints) {
      expect(diagram.summary).toContain(hint);
      expect(setDiagram.summary).toContain(hint);
    }
    expect(diagram.example).toContain("roots:");
    expect(diagram.example).toContain("orientation:");
    expect(setDiagram.example).toContain("roots:");
  });
});
