/**
 * Drawing on a part by hand (materials/draw-on-part.ts): a line becomes a
 * mark, and marks become the edit a script's `parts.paint` makes.
 */
import { asRevision, withUpgradePolicy, DEFAULT_SETTINGS, drawingCommand, drawOnPart, executeCommand, ownTypeName, PAINT_LIMITS, paintingCost, paintPart, paintRoom, partFinishes, strokeMark, type Command, type ModelState, type PaintMark, type PartDrawing, type PartTypeDefinition } from "../src";

const locker: PartTypeDefinition = {
  familyName: "Locker", typeName: "300 wide", category: "generic", source: { kind: "builtin", libraryVersion: "1.0.0" }, typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [450, 300] }], tagFields: ["mark"],
  geometry: [
    { kind: "box", center: [0, 0, 900], size: [450, 300, 1800] },
    { kind: "box", center: [226, 100, 900], size: [20, 20, 120], material: "part.handle" },
  ],
  materials: [{ id: "part.handle", name: "Handle", color: "#222222", metalness: 0.9 }],
};

const line = (x: number, extra: object = {}): PaintMark => ({ kind: "path", points: [x, 0, x, 100], stroke: "#d92626", strokeWidth: 8, ...extra });
const sheet = { width: 256, height: 1024 };
const on = (drawing: Partial<PartDrawing> = {}): PartDrawing => ({ finish: null, sheet, marks: [line(10)], faces: ["front"], ...drawing });

function run(model: ModelState, command: Command): ModelState {
  // This fixture represents a current model server with painting and part materials.
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function hall(): ModelState {
  const empty: ModelState = { modelId: "hall", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
    { type: "save_part_types", types: [{ typeId: "locker", definition: locker }] } as Command,
    ...["a", "b", "c"].map((id, i) => ({ type: "place_part", partId: id, typeId: "locker", levelId: "l1", position: { x: i * 400, y: 0 }, mark: `K-${i + 1}` }) as unknown as Command),
  ];
  return commands.reduce(run, empty);
}

const typeOf = (model: ModelState, part: string) => {
  const placed = model.elements[part];
  const type = placed?.kind === "part" ? model.elements[placed.typeId] : undefined;
  if (type?.kind !== "part_type") throw new Error(`${part} has no type`);
  return type;
};
const drawingOf = (definition: PartTypeDefinition, id: string) => definition.materials?.find((m) => m.id === id)?.textures;

describe("a line somebody draws", () => {
  it("keeps its shape with far fewer points, and its corners sharp", () => {
    const points = [...Array.from({ length: 500 }, (_, i) => ({ x: i * 0.5, y: 0 })), ...Array.from({ length: 500 }, (_, i) => ({ x: 249.5, y: i * 0.5 }))];
    expect(strokeMark(points, { color: "#1f62d0", width: 12 })).toEqual({ kind: "path", points: [0, 0, 249.5, 0, 249.5, 249.5], stroke: "#1f62d0", strokeWidth: 12 });
  });

  it("is a dot for one point, takes away for an eraser, and is nothing for none", () => {
    expect(strokeMark([{ x: 4, y: 5 }], { color: "#000000", width: 9, erase: true })).toEqual({ kind: "path", points: [4, 5], stroke: "#000000", strokeWidth: 9, erase: true });
    expect(strokeMark([], { color: "#000000", width: 9 })).toBeNull();
  });
});

describe("a drawing on a part", () => {
  it("goes on the solids of one finish, those with none of their own too, and leaves the rest", () => {
    expect(partFinishes(locker)).toEqual([null, "part.handle"]);
    const drawn = drawOnPart({}, locker, on());
    if ("problem" in drawn) throw new Error(drawn.problem);
    expect(partFinishes(drawn.definition)).toEqual(["part.drawing", "part.handle"]);
    expect(drawingOf(drawn.definition, "part.drawing")).toEqual({ paint: { color: { ...sheet, marks: [line(10)] } }, fit: "once", faces: ["front"] });
    // What parts.paint asks for the same solids gives the same part.
    const own = drawn.definition.materials?.find((m) => m.id === "part.drawing");
    expect(own && paintPart(locker, own, { replaces: null })).toEqual(drawn.definition);
  });

  it("starts from the look the type gives the solids with none of their own", () => {
    const drawn = drawOnPart({}, { ...locker, typeValues: { "material.id": "part.handle" } }, on());
    if ("problem" in drawn) throw new Error(drawn.problem);
    expect(partFinishes(drawn.definition)).toEqual(["part.handle_2", "part.handle"]);
    expect(drawn.definition.materials?.at(-1)).toMatchObject({ name: "Handle", color: "#222222", metalness: 0.9, textures: { fit: "once" } });
  });

  it("leaves solids with no finish looking the way the host shows them", () => {
    const drawn = drawOnPart({}, locker, on({ bare: { color: "#b59a7a", roughness: 0.85, metalness: 0 } }));
    if ("problem" in drawn) throw new Error(drawn.problem);
    expect(drawn.definition.materials?.at(-1)).toMatchObject({ color: "#b59a7a", roughness: 0.85, metalness: 0 });
  });

  it("lies over what the finish has when it is saved, unless the sheet was wiped", () => {
    const once = drawOnPart({}, locker, on());
    if ("problem" in once) throw new Error(once.problem);
    const marks = (fresh: boolean) => {
      const twice = drawOnPart({}, once.definition, on({ finish: "part.drawing", marks: [line(20)], fresh }));
      if ("problem" in twice) throw new Error(twice.problem);
      expect(twice.definition.materials).toHaveLength(2);
      return drawingOf(twice.definition, "part.drawing")?.paint?.color?.marks;
    };
    expect(marks(false)).toEqual([line(10), line(20)]);
    expect(marks(true)).toEqual([line(20)]);
  });

  it("says why when the finish is gone, its sheet changed or the marks don't fit", () => {
    const problem = (d: PartDrawing) => { const r = drawOnPart({}, locker, d); return "problem" in r ? r.problem : ""; };
    expect(problem(on({ finish: "part.gone" }))).toMatch(/doesn't have that finish/);
    expect(problem(on({ marks: Array.from({ length: PAINT_LIMITS.marks + 1 }, () => line(1)) }))).not.toBe("");
    const once = drawOnPart({}, locker, on());
    if ("problem" in once) throw new Error(once.problem);
    const other = drawOnPart({}, once.definition, on({ finish: "part.drawing", sheet: { width: 512, height: 512 } }));
    expect("problem" in other && other.problem).toMatch(/changed the size/);
  });

  it("counts what is left from the new marks alone, and agrees with counting them all", () => {
    const marks = Array.from({ length: 50 }, (_, i) => line(i));
    let spent = paintingCost({ ...sheet, marks: [] });
    for (const mark of marks) spent = paintRoom(sheet, spent, [mark]).spent;
    expect(spent).toEqual(paintingCost({ ...sheet, marks }));
    expect(paintRoom(sheet, { ...spent, marks: PAINT_LIMITS.marks }, [line(1)]).fits).toBe(false);
  });
});

describe("saving a drawing", () => {
  it("changes every copy with one edit", () => {
    const model = hall();
    const made = drawingCommand(model.elements, "locker", on(), "all");
    if ("problem" in made) throw new Error(made.problem);
    expect(made.command.type).toBe("save_part_types");
    const after = run(model, made.command);
    expect(["a", "b", "c"].map((id) => typeOf(after, id).id)).toEqual(["locker", "locker", "locker"]);
    expect(drawingOf(typeOf(after, "b").definition, "part.drawing")?.paint?.color?.marks).toHaveLength(1);
  });

  it("gives one copy a type of its own, in the same single edit, and leaves the others", () => {
    const model = hall();
    const typeName = ownTypeName(model.elements, "locker", "K-2");
    expect(typeName).toBe("300 wide, drawn on K-2");
    const made = drawingCommand(model.elements, "locker", on(), { partId: "b", typeName });
    if ("problem" in made) throw new Error(made.problem);
    const after = run(model, made.command);
    expect(typeOf(after, "a").definition).toEqual(typeOf(model, "a").definition);
    expect(typeOf(after, "b")).toMatchObject({ id: made.typeId, definition: { familyName: "Locker", typeName } });
    expect(ownTypeName(after.elements, "locker", "K-2")).toBe(`${typeName} 2`);
    const again = drawingCommand(after.elements, "locker", on(), { partId: "a", typeName });
    expect("problem" in again && again.problem).toMatch(/already a Locker called/);
  });

  it("says who deleted what, so the drawing can be kept", () => {
    const { elements } = hall();
    const { locker: _type, ...without } = elements;
    const gone = drawingCommand(without, "locker", on(), "all");
    expect("problem" in gone && gone.problem).toMatch(/deleted this part's type/);
  });
});
