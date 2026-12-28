/** @jest-environment node */
import { GeometryReader, IDENTITY } from "../src/import/geometry";
import { readStep } from "../src/read";

const body = { kind: "ref", id: 8 } as const;
const fixture = (shape: string) => readStep(`DATA;
#1=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,0.),(4.,4.,0.),(0.,4.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.)));
#2=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),((5,7,6)));
#6=${shape};
#7=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#6));
#8=IFCPRODUCTDEFINITIONSHAPE($,$,(#7));
ENDSEC;`);

it.each([true, false])("shares source loops across fit, indexed mesh and local file (preserve %s)", preserveFaceSets => {
  const file = fixture("IFCPOLYGONALFACESET(#1,.T.,(#2),$)");
  const reader = new GeometryReader(file, 1);
  const get = jest.spyOn(file.entities, "get");
  const frame = { ...IDENTITY, o: { x: 100, y: 200, z: 300 } };
  const shape = reader.readShape(body, frame, { meshPrisms: true, preserveFaceSets });
  const mesh = shape.meshes[0]!;
  expect(mesh.indices).toHaveLength(21);
  expect(mesh.positionsMm[0]).toBe(100);
  const local = reader.readMesh(body, IDENTITY);
  if (!local || !("triangles" in local)) throw new Error("Missing file mesh");
  expect(Math.max(...local.triangles)).toBe(4);
  expect(reader.readShape(body, IDENTITY, { meshPrisms: true }).meshes[0]?.positionsMm[0]).toBe(0);
  for (const id of [1, 2]) expect(get.mock.calls.filter(([key]) => key === id)).toHaveLength(1);
});

it("keeps the original source index space when compacting a template with unused vertices", () => {
  const file = fixture("IFCTRIANGULATEDFACESET(#1,$,.T.,((1,2,3)),(2,3,4))");
  const reader = new GeometryReader(file, 1);
  const mesh = reader.readShape(body, IDENTITY, { meshPrisms: true }).meshes[0]!;
  expect(Array.from(mesh.indices)).toEqual([0, 1, 2]);
  expect(Array.from(mesh.positionsMm)).toEqual([4, 0, 0, 4, 4, 0, 0, 4, 0]);
  const faces = reader.faceSetFaces(file.entities.get(6)!, IDENTITY);
  if (typeof faces === "string") throw new Error(faces);
  expect(faces[0]?.loops[0]?.[0]).toEqual({ x: 4, y: 0, z: 0 });
});

it("preserves strict mesh rejection when the prism reader tolerates a malformed point map", () => {
  const file = fixture("IFCTRIANGULATEDFACESET(#1,$,.T.,((1,2,3)),7)");
  const reader = new GeometryReader(file, 1);
  expect(reader.faceSetFaces(file.entities.get(6)!, IDENTITY)).toHaveLength(1);
  expect(reader.readShape(body, IDENTITY, { meshPrisms: true }).meshes).toHaveLength(0);
});
