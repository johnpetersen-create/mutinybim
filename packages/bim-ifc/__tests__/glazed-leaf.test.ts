/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeClassRegistry, classSolidsOf, landImport, MATERIAL_GLAZING_ID_KEY, withUpgradePolicy, type ClassSolidPart } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { importIfc, type StepFile } from "../src";
import { exported, num, ofType, ref, refs, text } from "./a13a-ifc-support";
import { hostModel, IfcText } from "./i9-fixtures";

const KEY = "architecture.glazed_leaf";
const DIVIDERS = "architecture.glazing_dividers";
beforeAll(() => installFirstPartyAddOns());

/** #977. Same IFC4 single swing and wall for every case, including the opaque control. */
function source(transparency: number, variant?: "covered" | "sidelight" | "detached" | "override" | "duplicate" | "unrelated", assignment?: "single" | "multiple") {
  const t = IfcText.start();
  const level = "Level 1", at = [1900, 0, 0] as const;
  t.storey(level, 0);
  const wall = t.wall(level, "Wall", [0, 0], 4400, 200, 2700);
  const solid = (w: number, d: number, h: number, x = 0, z = 0) =>
    t.extrude(t.rect(w, d, [x, 0]), h, t.axis3([0, 0, z]));
  // Keep the whole assembly 1,000 mm wide. Even a large sidelight next to an
  // opaque panel must not be mistaken for a glazed moving leaf.
  const inset = variant === "sidelight" ? 370 : 0;
  const frame = [solid(60, 85, 2100, -470), solid(60, 85, 2100, 470 - inset),
    solid(880 - inset, 85, 60, -inset / 2, 2040), solid(880 - inset, 85, 70, -inset / 2)];
  if (inset) frame.push(solid(inset, 45, 2100, 500 - inset / 2));
  if (variant === "covered") frame.push(solid(880, 45, 1970, 0, 70));
  const pane = solid(variant === "detached" ? 800 : 880 - inset, 16, 1970, -inset / 2, 70);
  const style = (items: number[], rgb: string, alpha: number) => {
    const colour = t.add("IFCCOLOURRGB", `$,${rgb}`);
    const shade = t.add("IFCSURFACESTYLESHADING", `#${colour},${alpha.toFixed(2)}`);
    const surface = t.add("IFCSURFACESTYLE", `$,.BOTH.,(#${shade})`);
    const other = assignment === "multiple" ? t.add("IFCSURFACESTYLE", `$,.BOTH.,(#${shade})`) : undefined;
    const ref = assignment ? t.add("IFCPRESENTATIONSTYLEASSIGNMENT", other ? `(#${surface},#${other})` : `(#${surface})`) : surface;
    for (const id of items) t.add("IFCSTYLEDITEM", `#${id},(#${ref}),$`);
  };
  style(frame, "0.12,0.12,0.12", 0);
  style([variant === "unrelated" ? solid(880, 16, 1970) : pane], "0.55,0.80,0.92", transparency);
  if (variant === "duplicate") style([pane], "0.12,0.12,0.12", 0);
  const cut = t.body([solid(1000, 230, 2100)]);
  const place = t.place(t.storeyPlacements.get(level)!, t.axis3(at));
  const opening = t.add("IFCOPENINGELEMENT", `${t.guid()},$,$,$,$,#${place},#${cut},$,.OPENING.`);
  const door = t.product(level, "IFCDOOR", "Door", at, t.body([...frame, pane]),
    "2100.,1000.,.DOOR.,.SINGLE_SWING_LEFT.,$");
  t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${wall},#${opening}`);
  t.add("IFCRELFILLSELEMENT", `${t.guid()},$,$,$,#${opening},#${door}`);
  if (variant === "override") t.pset("MutinyBIM_Architecture", [door], { GlazedLeaf: false });
  return t.text();
}

function convert(input: string, rotationDeg = 0) {
  const model = hostModel();
  const plan = importIfc(input, {
    model, referenceId: "ref", sourceKey: "test", sourceId: "v1", label: "Swing door", disciplines: ["architecture"],
    placement: { rotationDeg, dx: 0, dy: 0, dz: 0 },
  });
  const landed = withUpgradePolicy(() => true, () => landImport(model, plan.records));
  expect(landed.dropped).toEqual([]);
  const { elements } = landed.model;
  const openings = Object.values(elements).filter((e) => e.kind === "opening");
  expect(openings).toHaveLength(1);
  const door = openings[0]!;
  expect(door).toMatchObject({ openingType: "door", width: 1000, height: 2100, offset: 1900 });
  expect(elements[door.hostId]?.kind).toBe("wall");
  const parts = classSolidsOf(door, { elements, floorMm: 0 }, activeClassRegistry())!;
  return { model: landed.model, door, parts };
}

/** Read dimensions and transparency from the actual Body of the sole IfcDoor. */
function doorBody(file: StepFile, operation: string) {
  const doors = ofType(file, "IFCDOOR");
  expect(doors).toHaveLength(1);
  expect(text(doors[0], 11)).toBe(operation);
  const shape = file.entities.get(ref(doors[0]!, 6))!;
  const body = file.entities.get(refs(shape, 2)[0]!)!;
  const items = refs(body, 3);
  const styles = ofType(file, "IFCSTYLEDITEM");
  return items.map((id) => {
    const solid = file.entities.get(id)!;
    const profile = file.entities.get(ref(solid, 0));
    const styled = styles.find((s) => ref(s, 0) === id)!;
    const surface = file.entities.get(refs(styled, 1)[0]!)!;
    const shade = file.entities.get(refs(surface, 2)[0]!);
    expect(shade?.type).toBe("IFCSURFACESTYLESHADING");
    return [num(profile, 3), num(profile, 4), num(solid, 3), num(shade, 1)] as const;
  });
}

it("keeps a single assigned surface style through conversion and re-export", () => {
  const { model, door, parts } = convert(source(0.72, undefined, "single"));
  expect(door.values?.[KEY]).toBe(true);
  expect(parts.filter(p => p.look === "glazing")).toHaveLength(1);
  const { file } = exported(model);
  expect(doorBody(file, "SINGLE_SWING_LEFT").filter(([, , , alpha]) => alpha === 0.72)).toHaveLength(1);
});

it("does not infer glass from an opaque or ambiguous assignment or override an explicit value", () => {
  expect(convert(source(0, undefined, "single")).door.values?.[KEY]).toBeUndefined();
  expect(convert(source(0.72, undefined, "multiple")).door.values?.[KEY]).toBeUndefined();
  expect(convert(source(0.72, "override", "single")).door.values?.[KEY]).toBe(false);
});

it.each([0, 90])("keeps a styled pane separate from its opaque frame through IFC export and re-import at %i°", (rotation) => {
  const { model, door, parts } = convert(source(0.72), rotation);
  expect(door.values?.[KEY]).toBe(true);
  expect(parts.filter((p) => p.look === "glazing")).toHaveLength(1);
  expect(parts.some((p) => p.look !== "glazing")).toBe(true);
  const { file, text: output } = exported(model);
  const transparencies = doorBody(file, "SINGLE_SWING_LEFT").map(([, , , transparency]) => transparency);
  expect(transparencies).toEqual(parts.map((p) => p.look === "glazing" ? 0.72 : 0));
  // The direct Body styles must also work in a file stripped of the native property.
  expect(output).toContain("'GlazedLeaf'");
  expect(output).not.toContain("'GlazingDividers'");
  for (const input of [output, output.replaceAll("'GlazedLeaf'", "'Other'")]) {
    const again = convert(input);
    expect(again.door.values?.[KEY]).toBe(true);
    expect(again.door.values?.[DIVIDERS]).toBeUndefined();
    expect(again.parts.filter((p) => p.look === "glazing")).toHaveLength(1);
    expect(again.door.position).toEqual(door.position);
  }
});

it("keeps divided glazing and its opaque bars on one hosted swing door through native IFC", () => {
  const m = twoLevels("divided-glazing");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  const values = {
    [KEY]: true, [DIVIDERS]: JSON.stringify({ horizontal: [0.4], vertical: [0.35] }),
    "architecture.door_operation": "SINGLE_SWING_RIGHT",
  };
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall",
    s: 1900, side: -1, size: { widthMm: 1000, heightMm: 2100 }, values });
  const { file, text: output } = exported(m.head);
  expect(ofType(file, "IFCRELFILLSELEMENT")).toHaveLength(1);
  // The clear opening is 780 × 1870 mm. The 30 mm bars meet at 273 × 748 mm.
  // Opening to the wall's right, the door is turned to face that way, so its right hinge is on the file's left.
  const body = doorBody(file, "SINGLE_SWING_LEFT");
  expect(body).toHaveLength(7 + 3 + 4); // frame and rails, bars, panes
  expect(body).toEqual(expect.arrayContaining([
    [30, 45, 1870, 0], [258, 45, 30, 0], [492, 45, 30, 0],
    [258, 6, 733, 0.72], [258, 6, 1107, 0.72], [492, 6, 733, 0.72], [492, 6, 1107, 0.72],
  ]));
  expect(output).toContain("'GlazingDividers'");
  const again = convert(output);
  // The explicit host side alone determines the swing face here.
  expect(again.door.values).toMatchObject({ ...values, "architecture.door_swing": "OUTWARD" });
  const { elements } = m.head;
  expect(again.parts).toEqual(classSolidsOf(elements.door!, { elements, floorMm: 0 }, activeClassRegistry()));
});

it("keeps the opaque control opaque on import and export", () => {
  const { model, door, parts } = convert(source(0));
  expect(door.values?.[KEY]).toBeUndefined();
  expect(parts.some((p) => p.look === "glazing")).toBe(false);
  const { file, text: output } = exported(model);
  expect(ofType(file, "IFCSTYLEDITEM")).toHaveLength(0);
  expect(convert(output).parts.some((p) => p.look === "glazing")).toBe(false);
});

it.each(["SINGLE_SWING_RIGHT", "   "])("exports inherited glazing with operation %j and leaves an opaque instance on the same type opaque", (operation) => {
  const m = twoLevels("typed-glazing");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "create_element_type", typeId: "type", name: "Glazed", forKinds: ["opening"],
    values: { [KEY]: true, "architecture.door_operation": operation } });
  for (const mark of ["Clear", "Opaque"]) {
    m.ok({ type: "create_hosted", elementId: mark, mark, kind: "opening", openingType: "door", hostId: "wall", typeId: "type",
      s: mark === "Clear" ? 1900 : 4100, side: -1, size: { widthMm: 900, heightMm: 2100 },
      ...(mark === "Opaque" ? { values: { [KEY]: false } } : {}) });
  }
  const { text: output } = exported(m.head);
  for (const input of [output, output.replaceAll("'GlazedLeaf'", "'Other'")]) {
    const plan = importIfc(input, {
      model: hostModel(), referenceId: "ref", sourceKey: "test", sourceId: "v1", label: "Doors", disciplines: ["architecture"],
    });
    const doors = plan.records.filter((row) => row.kind === "opening");
    const values = Object.fromEntries(doors.map((d) => [d.mark, d.values?.[KEY] === true]));
    expect(values).toEqual({ Clear: true, Opaque: false });
  }
});

it("exports a storefront's double door as two framed panes, and a solid pair as one box", () => {
  const m = twoLevels("storefront-pair");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 127, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    values: { "architecture.wall_function": "CURTAIN", "material.id": "architecture.curtain_wall_glass" } });
  const door = (values: Record<string, unknown>) => {
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: 3000, side: 1,
      size: { widthMm: 1800, heightMm: 2100 }, values: { "architecture.door_operation": "DOUBLE_DOOR_SINGLE_SWING", ...values } });
    return exported(m.head).file;
  };
  const before = m.head;
  const transparencies = doorBody(door({}), "DOUBLE_DOOR_SINGLE_SWING").map(([, , , t]) => t);
  expect(transparencies.filter((t) => t === 0.72)).toHaveLength(2);
  expect(transparencies.filter((t) => t === 0)).toHaveLength(3 + 2 * 4);
  m.head = before;
  expect(ofType(door({ [KEY]: false }), "IFCSTYLEDITEM")).toHaveLength(0);
});

describe("a door drawn with glass, whatever its operation", () => {
  const hosted = (operation: string, storefront: boolean, values: Record<string, unknown> = {}) => {
    const m = twoLevels("drawn-glass");
    // A slanted wall, so each part must also be turned back into the door's own axes.
    m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 127, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4800, y: 3600 } },
      ...(storefront ? { values: { "architecture.wall_function": "CURTAIN", "material.id": "architecture.curtain_wall_glass" } } : {}) });
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: 1900, side: 1,
      size: { widthMm: 1000, heightMm: 2100 }, values: { "architecture.door_operation": operation, ...values } });
    const { elements } = m.head;
    const parts = classSolidsOf(elements.door!, { elements, floorMm: 0 }, activeClassRegistry())!;
    return { parts, ...exported(m.head) };
  };
  const heights = (parts: readonly ClassSolidPart[]) =>
    parts.map(({ shape, look }) => [shape.form === "prism" ? Math.round(shape.z1 - shape.z0) : null, look === "glazing" ? 0.72 : 0]);

  // [operation, parts drawn in a storefront, panes among them]
  it.each([
    ["SWING_FIXED_LEFT", 11, 2], ["SWING_FIXED_RIGHT", 11, 2],
    ["SLIDING_TO_LEFT", 13, 2], ["DOUBLE_DOOR_SLIDING", 13, 2],
    ["REVOLVING", 6, 2], ["ROLLINGUP", 11, 1], ["USERDEFINED", 8, 1],
  ] as const)("exports a storefront's %s door as the parts drawn and reads the file back the same", (operation, count, panes) => {
    const { parts, file, text: output } = hosted(operation, true);
    expect([parts.length, parts.filter((p) => p.look === "glazing").length]).toEqual([count, panes]);
    const body = doorBody(file, operation);
    expect(body.map(([, , height, clear]) => [Math.round(height ?? NaN), clear])).toEqual(heights(parts));
    const back = convert(output);
    expect(back.door.values?.["architecture.door_operation"]).toBe(operation);
    expect(heights(back.parts)).toEqual(heights(parts));
    // The storefront is what glazes this leaf, so the file must not turn it into the door's own setting.
    expect(back.door.values?.[KEY]).toBeUndefined();
  });

  it("keeps the glass beside a solid leaf in an ordinary wall, and doesn't read the leaf back as glazed", () => {
    const { parts, file, text: output } = hosted("SWING_FIXED_LEFT", false);
    expect(doorBody(file, "SWING_FIXED_LEFT").filter(([, , , clear]) => clear === 0.72)).toHaveLength(1);
    const back = convert(output);
    expect(back.door.values?.[KEY]).toBeUndefined();
    expect(heights(back.parts)).toEqual(heights(parts));
  });
});

it("sends a door type's bottom rail height out in the body and as a property, and reads it back", () => {
  const RAIL = "architecture.door_bottom_rail_mm";
  const m = twoLevels("bottom-rail");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "create_element_type", typeId: "type", name: "Tall rail", forKinds: ["opening"], values: { [KEY]: true, [RAIL]: 255, "architecture.door_operation": "SINGLE_SWING_LEFT" } });
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", typeId: "type", s: 1900, side: 1, size: { widthMm: 1000, heightMm: 2100 } });
  const { file, text: output } = exported(m.head);
  // The 780 mm clear width: the bottom rail, the 60 mm top rail, and the pane between them.
  expect(doorBody(file, "SINGLE_SWING_LEFT").filter(([width]) => width === 780)).toEqual([[780, 45, 255, 0], [780, 45, 60, 0], [780, 6, 1735, 0.72]]);
  expect(output).toMatch(/'BottomRailHeight',\$,IFC\w+\(255\.?\)/);
  const again = convert(output);
  const { elements } = m.head;
  expect(again.parts).toEqual(classSolidsOf(elements.door!, { elements, floorMm: 0 }, activeClassRegistry()));
});

it("sends a door type's stile width out in the body and as a property, and reads it back", () => {
  const m = twoLevels("stiles");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "create_element_type", typeId: "type", name: "Wide stile", forKinds: ["opening"], values: { [KEY]: true, "architecture.door_stile_mm": 125, "architecture.door_operation": "SINGLE_SWING_LEFT" } });
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", typeId: "type", s: 1900, side: 1, size: { widthMm: 1000, heightMm: 2100 } });
  const { file, text: output } = exported(m.head);
  const body = doorBody(file, "SINGLE_SWING_LEFT");
  // Two 125 mm stiles, and between them the 120 mm bottom rail, the matching top rail and the pane.
  expect(body.filter(([width]) => width === 125)).toHaveLength(2);
  expect(body.filter(([width]) => width === 650)).toEqual([[650, 45, 120, 0], [650, 45, 125, 0], [650, 6, 1805, 0.72]]);
  expect(output).toMatch(/'StileWidth',\$,IFC\w+\(125\.?\)/);
  const { elements } = m.head;
  expect(convert(output).parts).toEqual(classSolidsOf(elements.door!, { elements, floorMm: 0 }, activeClassRegistry()));
});

it("leaves other operations to their own geometry", () => {
  const input = source(0.72).replace(".SINGLE_SWING_LEFT.", ".DOUBLE_DOOR_SINGLE_SWING.");
  expect(convert(input).door.values?.[KEY]).toBeUndefined();
});

it.each(["covered", "sidelight", "detached", "duplicate", "unrelated", "override"] as const)("does not infer glazing for %s", (variant) => {
  const { door, parts } = convert(source(0.72, variant));
  expect(door.values?.[KEY]).toBe(variant === "override" ? false : undefined);
  expect(parts.some((p) => p.look === "glazing")).toBe(false);
});

it("a door's glass goes out in the colour and transparency of the material it names, its frame unchanged", () => {
  const m = twoLevels("glass-material");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: 1900, side: 1,
    size: { widthMm: 1000, heightMm: 2100 }, values: { [KEY]: true, "architecture.door_operation": "SINGLE_SWING_LEFT" } });
  const colours = (file: StepFile) => ofType(file, "IFCSURFACESTYLE").flatMap((style) => refs(style, 2).map((id) => {
    const shade = file.entities.get(id)!;
    const rgb = file.entities.get(ref(shade, 0))!;
    return [num(rgb, 1), num(rgb, 2), num(rgb, 3), num(shade, 1)].map((v) => Math.round((v ?? NaN) * 1000) / 1000);
  }));
  const frame = [0.12, 0.12, 0.12, 0];
  // Control: glass with no material keeps the look it always had.
  expect(colours(exported(m.head).file)).toEqual(expect.arrayContaining([[0.55, 0.8, 0.92, 0.72], frame]));
  m.ok({ type: "set_element_values", elementIds: ["door"], values: { [MATERIAL_GLAZING_ID_KEY]: "architecture.clear_glazing" } });
  const { file, text: output } = exported(m.head);
  const named = colours(file);
  // #c8e0ee at 0.32 opacity.
  expect(named).toEqual(expect.arrayContaining([[0.784, 0.878, 0.933, 0.68], frame]));
  expect(named).not.toContainEqual([0.55, 0.8, 0.92, 0.72]);
  // The file names the material, and the door still reads back as glazed.
  expect(output).toContain("'material.glazing_id'");
  expect(convert(output).parts.filter((p) => p.look === "glazing")).toHaveLength(1);
});
