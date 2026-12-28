import { GeometryReader, IDENTITY } from "../src/import/geometry";
import { readStep } from "../src/read";

it.each<[string, number]>([["1,2,3,4", 1], ["1,4,3,2", -1]])("triangulates a concave IFC quad in the YZ plane with winding %s", (order, sign) => {
  const file = readStep(`DATA;
#1=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,1.,1.),(0.,4.,0.),(0.,0.,4.)),$);
#2=IFCINDEXEDPOLYGONALFACE((${order}));
#3=IFCPOLYGONALFACESET(#1,.F.,(#2),$);
#4=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#3));
#5=IFCPRODUCTDEFINITIONSHAPE($,$,(#4));
ENDSEC;`);
  const reader = new GeometryReader(file, 1);
  const { indices, positionsMm: p } = reader.readShape({ kind: "ref", id: 5 }, IDENTITY).meshes[0]!;
  expect(indices).toHaveLength(6);
  // The outer right triangle has area 8. The notch removes 2. Both triangles must face the same way.
  const area = (i: number) => {
    const a = 3 * indices[i]!, b = 3 * indices[i + 1]!, c = 3 * indices[i + 2]!;
    return ((p[b + 1]! - p[a + 1]!) * (p[c + 2]! - p[a + 2]!) - (p[b + 2]! - p[a + 2]!) * (p[c + 1]! - p[a + 1]!)) / 2;
  };
  expect(area(0) * sign).toBeGreaterThan(0);
  expect(area(3) * sign).toBeGreaterThan(0);
  expect(Math.abs(area(0)) + Math.abs(area(3))).toBe(6);
});
