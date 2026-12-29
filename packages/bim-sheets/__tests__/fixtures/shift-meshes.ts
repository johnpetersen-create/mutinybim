import type { IfcAPI } from "web-ifc";

/**
 * web-ifc handing back meshes this far (metres, along the file's X) from where
 * the file puts them: every object's, or only those `which` picks by express id.
 */
export function shiftMeshes(api: IfcAPI, byMetres: number, which: (id: number) => boolean = () => true): void {
  const real = api.GetFlatMesh.bind(api);
  jest.spyOn(api, "GetFlatMesh").mockImplementation((model, id) => {
    const mesh = real(model, id);
    if (!which(id)) return mesh;
    const get = (i: number) => {
      const g = mesh.geometries.get(i);
      return { ...g, flatTransformation: g.flatTransformation.map((v, k) => (k === 12 ? v + byMetres : v)) };
    };
    const geometries = new Proxy(mesh.geometries, { get: (all, key) => (key === "get" ? get : key === "size" ? () => all.size() : undefined) });
    return { ...mesh, geometries };
  });
}
