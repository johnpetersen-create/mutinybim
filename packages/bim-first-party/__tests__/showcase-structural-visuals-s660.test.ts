/**
 * @jest-environment node
 *
 * Showcase S-660: a slice of framed building and one of every piece of the structural visual library.
 */
import { boxAroundAabb, boxCorners, buildSheetSceneFor, cameraFrame, elementsAabb, partVisual, playCopy, sceneToSvg, sheetProof, type BimElement, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { STRUCTURAL_VISUAL_PIECES } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { STRUCTURAL_VISUALS_GROUP, STRUCTURAL_VISUALS_MASONRY_GROUP, STRUCTURAL_VISUALS_PARTS, STRUCTURAL_VISUALS_PIECES_GROUP, STRUCTURAL_VISUALS_SHEET, STRUCTURAL_VISUALS_VIEWS } from "../src/seed/showcase-structural-visuals";

const model = createShowcaseDemoModel("showcase-s660");
const ids = [...STRUCTURAL_VISUALS_PARTS.slice, ...STRUCTURAL_VISUALS_PARTS.pieces, ...STRUCTURAL_VISUALS_PARTS.masonry];

/** The file that stands for part `id` of `m`, if one does. */
function fileOf(m: ModelState, id: string) {
  const part = m.elements[id], type = part?.kind === "part" ? m.elements[part.typeId] : undefined;
  if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error(`${id} isn't a placed part`);
  return withModelStatePacks(m, () => partVisual(type.definition, part));
}

describe("Showcase S-660: structural pieces in detail", () => {
  it("places every piece of the library, each drawn in detail and out of sight on other sheets", () => {
    expect(STRUCTURAL_VISUALS_PARTS.pieces).toHaveLength(STRUCTURAL_VISUAL_PIECES.length);
    for (const id of ids) expect([id, fileOf(model, id)?.uri.slice(0, 29)]).toEqual([id, "data:model/gltf-binary;base64"]);
    for (const group of [STRUCTURAL_VISUALS_GROUP, STRUCTURAL_VISUALS_PIECES_GROUP, STRUCTURAL_VISUALS_MASONRY_GROUP]) expect(model.elements[group]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
  });

  it("frames every masonry, reinforcement and steel piece in the saved perspective", () => {
    const view = model.elements[STRUCTURAL_VISUALS_VIEWS.masonry] as ViewElement;
    expect(view.props).toMatchObject({ visualStyle: "realistic", groupDisplay: { [STRUCTURAL_VISUALS_MASONRY_GROUP]: "show" } });
    const camera = view.props!.camera3d!;
    const frame = cameraFrame(camera);
    const eye = frame.project(camera.eye).near;
    const slope = Math.tan(camera.fovDeg * Math.PI / 360);
    expect(STRUCTURAL_VISUALS_PARTS.masonry).toHaveLength(59);
    for (const id of STRUCTURAL_VISUALS_PARTS.masonry) {
      const bounds = elementsAabb(model, [id])!;
      for (const corner of boxCorners(boxAroundAabb(bounds))) {
        const { u, v, near } = frame.project(corner);
        const halfHeight = (eye - near) * slope;
        expect({ id, inFrame: Math.abs(u) < halfHeight * 4 / 3 && Math.abs(v) < halfHeight }).toEqual({ id, inFrame: true });
      }
    }
  });

  it("shows the same framing in detail and as plain bodies", () => {
    const view = (id: string) => model.elements[id];
    expect(view(STRUCTURAL_VISUALS_VIEWS.detailed)).toMatchObject({ props: { visualStyle: "realistic" } });
    expect(view(STRUCTURAL_VISUALS_VIEWS.plain)).toMatchObject({ props: { visualStyle: "hidden_line" } });
  });

  it("gives equal parts one file, so a repeated joist costs one mesh", () => {
    const files = new Set(STRUCTURAL_VISUALS_PARTS.slice.map((id) => fileOf(model, id)?.uri));
    expect(files.size).toBeLessThan(STRUCTURAL_VISUALS_PARTS.slice.length / 2);
  });

  it("gives a guest the plain bodies, and no file or type parameter", () => {
    // The sheet's own group is hidden, so none of it reaches a guest. Stand the pieces in plain sight to see what would.
    expect(Object.keys(playCopy(model).model.elements).filter((id) => id.startsWith("s660-"))).toEqual([]);
    const shown = Object.fromEntries(STRUCTURAL_VISUALS_PARTS.pieces.map((id) => [id, { ...model.elements[id], groupId: undefined } as unknown as BimElement]));
    const copy = playCopy({ ...model, elements: { ...model.elements, ...shown } });
    for (const id of STRUCTURAL_VISUALS_PARTS.pieces) {
      const part = copy.model.elements[id], type = part?.kind === "part" ? copy.model.elements[part.typeId] : undefined;
      if (type?.kind !== "part_type") throw new Error(`${id} isn't in the guest's copy`);
      expect(type.definition.geometry.length > 0 || type.definition.model !== undefined).toBe(true);
      expect(JSON.stringify(type)).not.toMatch(/detailed_model|gltf/);
      expect(fileOf(copy.model, id)).toBeUndefined();
    }
  });

  it("leaves every other part of the Showcase as it was: its own file, or none", () => {
    let files = 0, others = 0;
    withModelStatePacks(model, () => {
      for (const part of Object.values(model.elements)) {
        const type = part.kind === "part" ? model.elements[part.typeId] : undefined;
        if (part.kind !== "part" || type?.kind !== "part_type" || type.definition.typeValues.detailed_model !== undefined) continue;
        others += 1;
        if (type.definition.visualAsset) files += 1;
        expect(partVisual(type.definition, part)).toBe(type.definition.visualAsset);
      }
    });
    expect(others).toBeGreaterThan(100);
    expect(files).toBeGreaterThan(0);
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, STRUCTURAL_VISUALS_SHEET, { projectName: "Showcase" });
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
    expect(sceneToSvg(buildSheetSceneFor(model, STRUCTURAL_VISUALS_SHEET, { projectName: "Showcase" }))).toContain("S-660");
  });
});
