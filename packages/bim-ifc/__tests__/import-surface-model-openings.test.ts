/**
 * @jest-environment node
 *
 * A door or window whose body is a set of faces (IfcFaceBasedSurfaceModel or IfcShellBasedSurfaceModel, as Revit
 * writes many door and window families, often through a mapped item) has a position: its corners. Before, the reader
 * skipped those shapes, so the door or window stayed linked as "its position couldn't be read".
 *
 * Fails on main: both openings stayed on the linked model.
 */
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Shell", disciplines: ["architecture"] };

/** The six faces of a box from `min` to `max`, as a connected face set (or a closed shell). */
function boxFaces(f: IfcText, min: readonly [number, number, number], max: readonly [number, number, number], entity: "IFCCONNECTEDFACESET" | "IFCCLOSEDSHELL"): number {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const p = (x: number, y: number, z: number) => f.pt(x, y, z);
  const quads: ReadonlyArray<readonly (readonly [number, number, number])[]> = [
    [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
  ];
  const faces = quads.map((q) => {
    const loop = f.add("IFCPOLYLOOP", `(${q.map(([x, y, z]) => `#${p(x, y, z)}`).join(",")})`);
    return f.add("IFCFACE", `(#${f.add("IFCFACEOUTERBOUND", `#${loop},.T.`)})`);
  });
  return f.add(entity, `(${faces.map((id) => `#${id}`).join(",")})`);
}

/** A 1200 × 1500 window, 900 mm up, centred `x` along a wall on y = 0, its body a surface model reached through a mapped item. */
function surfaceWindow(f: IfcText, wall: number, mark: string, x: number, model: "IFCFACEBASEDSURFACEMODEL" | "IFCSHELLBASEDSURFACEMODEL"): void {
  const at = [x, 0, 900] as const;
  const pos = f.place(f.storeyPlacements.get("Level 1") ?? null, f.axis3(at));
  const hole = f.body([f.extrude(f.rect(1200, 400), 1500)]);
  const voidElement = f.add("IFCOPENINGELEMENT", `${f.guid()},$,'Opening',$,$,#${pos},#${hole},$,.OPENING.`);
  f.add("IFCRELVOIDSELEMENT", `${f.guid()},$,$,$,#${wall},#${voidElement}`);
  const faces = boxFaces(f, [-600, -25, 0], [600, 25, 1500], model === "IFCFACEBASEDSURFACEMODEL" ? "IFCCONNECTEDFACESET" : "IFCCLOSEDSHELL");
  const surface = f.add(model, `(#${faces})`);
  const mapped = f.add("IFCSHAPEREPRESENTATION", `#${f.context},'Body','SurfaceModel',(#${surface})`);
  const map = f.add("IFCREPRESENTATIONMAP", `#${f.axis3([0, 0, 0])},#${mapped}`);
  const operator = f.add("IFCCARTESIANTRANSFORMATIONOPERATOR3D", `$,$,#${f.pt(0, 0, 0)},1.,$`);
  const item = f.add("IFCMAPPEDITEM", `#${map},#${operator}`);
  const shape = f.body([item], "Body", "MappedRepresentation");
  const window = f.product("Level 1", "IFCWINDOW", mark, at, shape, "1500.,1200.", { tag: mark });
  f.add("IFCRELFILLSELEMENT", `${f.guid()},$,$,$,#${voidElement},#${window}`);
}

describe("a door or window whose body is a surface model", () => {
  it("converts, centred where the file has it along its wall", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const wall = f.wall("Level 1", "Wall", [0, 0], 8000, 200, 3000);
    surfaceWindow(f, wall, "W-FACES", 2000, "IFCFACEBASEDSURFACEMODEL");
    surfaceWindow(f, wall, "W-SHELL", 6000, "IFCSHELLBASEDSURFACEMODEL");
    const plan = importIfc(f.text(), opts);
    expect(plan.report.classes.find((c) => c.classId === "arch.window")).toMatchObject({ converted: 2, linked: [] });
    const openings = plan.records.filter((r) => r.kind === "opening").map((r) => (r.kind === "opening" ? Math.round(r.offset) : null));
    expect(openings.sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([2000, 6000]);
  });
});
