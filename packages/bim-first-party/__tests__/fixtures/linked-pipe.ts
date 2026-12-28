import type { LinkedSurfaceSource } from "@permitzip/bim-kernel";

/** A linked model with one 1-1/8 in. pipe, 200 mm long along Y, centred on a point in mm. */
export function linkedPipe({ x, y, z }: { readonly x: number; readonly y: number; readonly z: number }): LinkedSurfaceSource {
  const d = 28.575, r = d / 2;
  return {
    linkId: "services", modelId: "services", label: "Services",
    elements: [{
      globalId: "7SvcPipe0000000000000L", name: "Water main", ifcClass: "IFCPIPESEGMENT", kind: "pipe", box: [x - r, y - 100, z - r, x + r, y + 100, z + r],
      straight: { from: [x, y - 100, z], to: [x, y + 100, z], shape: "round", widthMm: d, heightMm: d },
    }],
  };
}
