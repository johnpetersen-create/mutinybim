import { createHash } from "node:crypto";
import { glb } from "../../../packages/bim-geometry/testing/glb";

/** A binary glTF of one triangle, as somebody's library holds it. `change` is made to its description. */
export function smallLook(size = 1, change: Record<string, unknown> = {}) {
  const bytes = glb({
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], ...change,
  }, [["VEC3", 5126, [0, 0, 0, size, 0, 0, 0, size, 0]]]);
  const hash = (algorithm: string) => createHash(algorithm).update(bytes).digest("hex");
  return { bytes, digest: `sha384:${hash("sha384")}`, address: `/api/library/blobs/${hash("sha256")}.glb` };
}

/** A part type that shows it, and one part of it. */
export const lookPart = (name: string, look: { readonly digest?: string; readonly address: string }) => ({
  type: "place_part", partId: `${name}-1`, typeId: name, levelId: "level-1", position: { x: 0, y: 0 },
  partType: {
    familyName: name, typeName: name, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }], tagFields: [], source: { kind: "script" },
    geometry: [{ kind: "box", center: [0, 0, 500], size: [400, 400, 1000] }], visualAsset: { format: "glb", uri: look.address, ...(look.digest ? { digest: look.digest } : {}) },
  },
});
