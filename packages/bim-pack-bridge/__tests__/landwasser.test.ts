/** @jest-environment node */
import { readIfcSource } from "@permitzip/bim-ifc";
import { createFlythroughSampler } from "@permitzip/bim-kernel";
import { buildLandwasser } from "../examples/landwasser/model";
import { decodeBridgeAlignment, decodeBridgeSubstructure } from "../src";

describe("standalone Landwasser bridge", () => {
  const { model, infrastructure, ifc, findings, packs } = buildLandwasser();

  it("builds the six vaults on one curve with no railway pack", () => {
    expect(packs.map(p => p.manifest.id)).toEqual(["bridge"]);
    expect(findings).toEqual([]);
    const elements = Object.values(model.elements);
    expect(elements.some(el => el.kind.startsWith("rail."))).toBe(false);
    expect(elements.filter(el => el.id.startsWith("vault-"))).toHaveLength(6);
    expect(elements.map(decodeBridgeSubstructure).filter(el => el?.bridgeSubstructure.role === "pier")).toHaveLength(5);
    expect(elements.map(decodeBridgeSubstructure).filter(el => el?.bridgeSubstructure.role === "abutment")).toHaveLength(2);
    expect(decodeBridgeAlignment(model.elements.albula)?.alignmentSpec.horizontal).toMatchObject([
      { kind: "circular_arc", lengthMm: 142000, startRadiusMm: 100000 },
    ]);
  });

  it("keeps all site assets inline and the same five views available after serialization", () => {
    const json = JSON.stringify(model);
    expect(json).not.toContain("/alps/");
    const { elements } = JSON.parse(json) as typeof model;
    expect(elements["swiss-relief"]).toMatchObject({ role: "existing", faces: { length: 8192 } });
    expect(elements.site).toMatchObject({ visualContext: { imageryDrape: { uri: expect.stringMatching(/^data:image\/png;base64,/) } } });
    for (const id of ["alps", "portal", "river"]) {
      expect(elements[id]).toMatchObject({ definition: { visualAsset: { uri: expect.stringMatching(/^data:model\/gltf-binary;base64,Z2xU/) } } });
    }
    expect(Object.values(elements).filter(el => el.kind === "view")).toHaveLength(5);
    const view = elements.viaduct;
    if (view?.kind !== "view" || !view.props?.flythrough) throw new Error("Missing flythrough");
    const path = createFlythroughSampler(view.props.flythrough);
    expect(path.durationSec).toBe(24);
    expect(path.sample(24).pose.eyeMm).toEqual(path.sample(0).pose.eyeMm);
  });

  it("exchanges the physical structure and alignment without terrain or display proxies", () => {
    expect(infrastructure.elements["swiss-relief"]).toBeUndefined();
    expect(ifc).toContain("IFCBRIDGE(");
    expect(ifc).not.toContain("IFCRAILWAY(");
    const { products } = readIfcSource(ifc, { sourceId: "bridge", label: "Landwasser", disciplines: ["civil", "structural"] });
    expect(products).toHaveLength(30);
    expect(products.filter(p => p.entity === "IfcAlignment")).toHaveLength(1);
    expect(products.every(p => p.geometry.bounds)).toBe(true);
  });
});
