/** @jest-environment node */
import { GeometryReader, IDENTITY } from "../src/import/geometry";
import { readStep } from "../src/read";

const body = { kind: "ref", id: 8 } as const;
const shifted = { ...IDENTITY, o: { x: 10, y: 20, z: 30 } };
const sample = (items: string) => readStep(`DATA;
#1=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,0.),(4.,4.,0.),(0.,4.,0.),(1.,1.,0.),(2.,1.,0.),(2.,2.,0.)));
${items}
#7=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#6));
#8=IFCPRODUCTDEFINITIONSHAPE($,$,(#7));
ENDSEC;`);

it("resumes a limited fit once, reprojects by placement and still enforces a smaller budget", () => {
  const file = sample(`#2=IFCINDEXEDPOLYGONALFACE((1,2,3));
    #3=IFCINDEXEDPOLYGONALFACE((1,3,4));
    #6=IFCPOLYGONALFACESET(#1,.T.,(#2,#3),(2,3,4,1));`);
  const reader = new GeometryReader(file, 100);
  const set = file.entities.get(6)!;
  const get = jest.spyOn(file.entities, "get");
  expect(reader.faceSetFaces(set, IDENTITY, 2, 3)).toMatch(/at least 6 face corners/);
  const local = reader.readMesh(body, IDENTITY);
  expect(local).toHaveProperty("triangles");
  const placed = reader.faceSetFaces(set, shifted, 2, 6);
  if (typeof placed === "string") throw new Error(placed);
  expect(placed[0]?.loops[0]?.[0]).toEqual({ x: 410, y: 20, z: 30 });
  expect(placed[1]?.loops[0]?.[2]).toEqual({ x: 10, y: 20, z: 30 });
  expect(reader.faceSetFaces(set, shifted, 2, 5)).toMatch(/at least 6 face corners/);
  expect(reader.faceSetFaces(set, shifted, 1, 6)).toMatch(/2 faces, more than the 1/);
  expect(reader.readMesh(body, shifted)).not.toEqual(local);
  expect(reader.readMesh(body, IDENTITY)).toBe(local);
  // A larger budget can visit a previously refused face again, never the accepted prefix.
  for (const id of [1, 2]) expect(get.mock.calls.filter(([key]) => key === id)).toHaveLength(1);
});

it("counts the hole that first crossed the budget even after a wider read", () => {
  const file = sample(`#2=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),((5,7,6)));
    #6=IFCPOLYGONALFACESET(#1,$,(#2),$);`);
  const reader = new GeometryReader(file, 1);
  const read = (limit: number) => reader.faceSetFaces(file.entities.get(6)!, IDENTITY, 1, limit);
  expect(read(6)).toMatch(/at least 7 face corners/);
  const faces = read(7);
  if (typeof faces === "string") throw new Error(faces);
  expect(faces[0]?.loops.map(loop => loop.length)).toEqual([4, 3]);
  expect(read(3)).toMatch(/at least 4 face corners/);
  expect(read(4)).toMatch(/at least 7 face corners/);
});

it("never publishes an accepted prefix when a later triangle has a broken remap", () => {
  const file = sample("#6=IFCTRIANGULATEDFACESET(#1,$,.T.,((1,2,3),(1,3,4)),(1,2,3,99));");
  const reader = new GeometryReader(file, 1);
  const set = file.entities.get(6)!;
  expect(reader.faceSetFaces(set, IDENTITY, 2, 3)).toMatch(/at least 6 face corners/);
  expect(reader.readMesh(body, IDENTITY)).toEqual({ unread: "its faces couldn't be read (a face that couldn't be read)" });
  expect(reader.faceSetFaces(set, IDENTITY)).toBe("a face that couldn't be read");
});

it("avoids reopening a cached shell and keeps oriented and unoriented reads separate", () => {
  const file = sample(`#30=IFCCARTESIANPOINT((0.,0.,0.));#31=IFCCARTESIANPOINT((2.,0.,0.));#32=IFCCARTESIANPOINT((0.,1.,0.));
    #2=IFCPOLYLOOP((#30,#31,#32));#3=IFCFACEOUTERBOUND(#2,.F.);
    #4=IFCFACE((#3));#5=IFCCLOSEDSHELL((#4));#6=IFCFACETEDBREP(#5);`);
  const reader = new GeometryReader(file, 1);
  const shells = jest.spyOn(reader, "shellFaces");
  reader.readShape(body, IDENTITY, { meshPrisms: true });
  expect(shells).toHaveBeenCalledTimes(1);
  shells.mockClear();
  const mesh = reader.readMesh(body, IDENTITY);
  expect(reader.readMesh(body, IDENTITY)).toBe(mesh);
  expect(shells).toHaveBeenCalledTimes(1);
  expect(shells.mock.calls[0]?.[2]).toBe(true);
  expect(reader.readMesh(body, shifted)).not.toEqual(mesh);
  expect(shells).toHaveBeenCalledTimes(2);
});
