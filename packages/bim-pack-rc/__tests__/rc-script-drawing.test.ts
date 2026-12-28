import { executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { measure } from "@permitzip/bim-units";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { concreteStructureRecord, constructionJointRecord, penetrationRecord, rebarSetRecord, decodeConcreteStructure, decodeConstructionJoint, decodePenetration, decodeRebarSet, RC_IFC_RELATIONS, RC_CLASSES, rc, RC_PACK, RC_PACK_READS, RC_CLASS_SOLIDS, RC_ELEMENT_KINDS, type RcScriptContext } from "../src";

const packs = PackSet.create([RC_PACK]);
const m = (x: number) => measure("length", x, "m");
const x = { x: 1, y: 0, z: 0 }, y = { x: 0, y: 1, z: 0 }, z = { x: 0, y: 0, z: 1 };
const regions = [{ id: "wall", name: "Wall", role: "back_wall", minX: 0, maxX: m(4), minY: 0, maxY: 400,
  baseZ: 0, topZ: m(3), topSlope: { axis: "x", startZ: 3000, endZ: 2500 } }] as const;

function fixture() {
  let model: ModelState = twoLevels("rc-script").head;
  const ctx: RcScriptContext = {
    model: { levels: () => [{ id: "L1", name: "Level 1" }] },
    edit(command) {
      const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
      if (!result.ok) throw new Error(command.type + " " + result.error.message);
      model = result.model;
    },
    read: (id, args) => RC_PACK_READS.find(r => r.id === id)!.run(model, args),
    calc: request => runPackCalc(packs, request),
  };
  const hostId = rc.concreteStructure(ctx, { level: "level 1", name: "Test wall", nominalCover: m(0.04), regions, translucent: true });
  const joint = rc.constructionJoint(ctx, { hostId, regionIds: ["wall"], elevation: 650, baseSlabTopZ: 450 });
  const hole = rc.penetration(ctx, { hostId, regionId: "wall", name: "Pipe", shape: "circle",
    throughAxis: "y", centerU: 2000, centerZ: 1500, diameter: m(0.5) });
  const frame = { origin: { x: 200, y: 80, z: 100 }, uAxis: x, vAxis: z, distributionAxis: z };
  const bars = rc.rebarSet(ctx, { level: "L1", hostId, barMark: "B1", shapeCode: "00", diameter: 16,
    layer: "T2", cover: 40, dims: { A: m(3) }, frame, count: 2, spacing: 180 });
  return { ctx, hostId, joint, hole, bars, frame, head: () => model };
}

it("runs all RC helpers through registered commands, reads and calcs in model units", () => withPackSet(packs, () => {
  const { ctx, hostId, joint, hole, bars, frame } = fixture();
  expect(rc.bbsSchedule(ctx)).toMatchObject({ totalBarCount: 2, totalLengthM: 6 });
  rc.updateConcreteStructure(ctx, hostId, { nominalCover: 35, regions, translucent: false, concreteGrade: "C40/50" });
  rc.moveConstructionJoint(ctx, joint, { deltaZ: m(-0.05) });
  rc.updatePenetration(ctx, hole, { centerU: 2100, diameter: 600 });
  rc.updateRebarSet(ctx, bars, { frame, count: 3, diameter: 20, dims: { A: 2500 }, cover: 35, spacing: m(0.15) });
  rc.extendRebarSet(ctx, bars, { count: 4, spacing: 160, startOffset: 20, dimsEnd: { A: 2200 } });
  rc.moveRebarBars(ctx, bars, [{ index: 0, delta: { x: 10, y: 0, z: 0 }, layerOverride: "T1" }]);
  rc.addRebarBars(ctx, bars, { bars: [{ id: "extra", offset: { x: 0, y: 40, z: 20 }, layer: "T1", dimsOverride: { A: 1200 } }] });
  rc.invertRebarLayout(ctx, bars, { inverted: true, originShift: { x: 0, y: 10, z: 0 } });
  expect(rc.bbsSchedule(ctx, { hostId })).toMatchObject({ totalBarCount: 5, totalLengthM: 10.6 });
  expect(rc.structureSummary(ctx, hostId)).toMatchObject({ totalBarCount: 5 });
  expect(rc.steelConcreteRatio(ctx, { steelMassKg: 20, concreteVolumeM3: 2 })).toMatchObject({ ok: true });
  for (const [mm, pass] of [[639, false], [640, true], [641, true]] as const) {
    expect(rc.lapLengthCheck(ctx, { diameter: 16, multiplierD: 40, providedLap: m(mm / 1000) })).toMatchObject({ ok: true, run: { detail: { pass } } });
  }
  expect(() => rc.updateRebarSet(ctx, bars, { diameter: Infinity })).toThrow(/finite/);
  expect(() => rc.updateRebarSet(ctx, bars, { diameter: measure("area", 1, "m2") })).toThrow(/length/);
  expect(() => rc.constructionJoint(ctx, { hostId, elevation: 700, level: "absent" })).toThrow(/Unknown level/);
}));

it("projects the sloped wall, opening, bars and joint only in visible sections", () => withPackSet(packs, () => {
  const { head, hostId, joint, hole, bars } = fixture();
  const elements = head().elements;
  const plan = { elements, levelId: "L1", scale: 50, detail: "fine", lookingUp: false, drawing: "view", connectedTo: () => null } as const;
  const row = (id: string) => RC_ELEMENT_KINDS.find(r => r.kind === elements[id]!.kind)!;
  const section = (id: string, side = false, offset = 0) => row(id).sectionGraphics!(elements[id]!, {
    ...plan, floorMm: 0, cutStart: { x: 1000, y: offset }, axis: side ? y : x, look: side ? x : y, depthMm: 4000,
  })?.map(g => g.graphic);
  for (const id of [hostId, joint, hole, bars]) {
    const el = elements[id]!, kind = row(id);
    expect(kind.anchor!(el)).toBeTruthy();
    expect(kind.tagText!(el, elements)).toBeTruthy();
    expect(kind.shape!.points!(el)!.length).toBeGreaterThan(0);
    if (kind.planGraphics) expect(kind.planGraphics(el, plan)!.length).toBeGreaterThan(0);
  }
  expect(RC_CLASS_SOLIDS[0]!.solids(elements[hostId]!, { elements, floorMm: 0 })?.[0]?.look).toBe("translucent");
  expect(section(hostId)).toMatchObject([{ form: "polyline", pen: "cut", points: [
    { x: -1000, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 2500 }, { x: -1000, y: 3000 },
  ] }]);
  expect(section(joint)).toMatchObject([{ form: "line" }, { form: "text" }]);
  expect(section(hole)).toMatchObject([{ form: "arc", radiusMm: 250 }]);
  expect(section(hole, true)).toMatchObject([{ form: "line" }, { form: "line" }]);
  expect(section(bars)).toMatchObject([{ form: "polyline" }, { form: "polyline" }]);
  expect(section(bars, true)).toMatchObject([{ form: "arc", radiusMm: 8 }, { form: "arc", radiusMm: 8 }]);
  for (const id of [hostId, joint, hole, bars]) for (const offset of [900, -4500]) expect(section(id, false, offset)).toEqual([]);
}));

it("retains a long rectangular tunnel intersecting a shallow cut and suppresses it just beyond the end", () => withPackSet(packs, () => {
  const { ctx, head, hostId } = fixture();
  const id = rc.penetration(ctx, { hostId, regionId: "wall", name: "Duct", shape: "rectangle",
    throughAxis: "x", centerU: 200, centerZ: 800, width: 100, height: 150 });
  const elements = head().elements, el = elements[id]!;
  const row = RC_ELEMENT_KINDS.find(r => r.kind === el.kind)!;
  const view = { elements, levelId: "L1", scale: 50, detail: "fine", lookingUp: false, drawing: "view", connectedTo: () => null } as const;
  expect(row.planGraphics!(el, view)).toHaveLength(3);
  const section = (start: number) => row.sectionGraphics!(el, {
    ...view, floorMm: 0, cutStart: { x: start, y: 0 }, axis: y, look: x, depthMm: 50,
  });
  expect(section(-51)).toEqual([]);
  expect(section(-50)).toMatchObject([{ depthMm: 50, graphic: { form: "rect", size: { x: 100, y: 150 } } }]);
  expect(section(3999)).toMatchObject([{ depthMm: 0 }]);
  expect(section(4001)).toEqual([]);
}));

it("updates hosted spatial bounds with the concrete and preserves all three records on a refused resize", () => withPackSet(packs, () => {
  const { ctx, head, hostId, joint, hole } = fixture();
  const original = head();
  const enlarged = [{ ...regions[0], maxX: 5000, minY: -200, maxY: 800 }];
  rc.updateConcreteStructure(ctx, hostId, { regions: enlarged });
  const changed = head();
  const envelope = { minXMm: 0, maxXMm: 5000, minYMm: -200, maxYMm: 800 };
  for (const id of [joint, hole]) {
    const child = changed.elements[id]!;
    expect(child.version).toBe(original.elements[id]!.version + 1);
    expect(child).toMatchObject({ [id === hole ? "rcPenetration" : "rcJoint"]: { bounds2d: envelope } });
    const kind = RC_ELEMENT_KINDS.find(k => k.kind === child.kind)!;
    expect(kind.anchor!(child)).toEqual({ x: id === hole ? 2000 : 2500, y: 300 });
  }
  expect(() => rc.updateConcreteStructure(ctx, hostId, { regions: [{ ...enlarged[0]!, maxX: 2250 }] })).toThrow(/bounds/);
  expect(head()).toBe(changed);
  rc.updateConcreteStructure(ctx, hostId, { regions: enlarged, note: "verified" });
  expect(head().elements[joint]!.version).toBe(changed.elements[joint]!.version);
  expect(head().elements[hole]!.version).toBe(changed.elements[hole]!.version);
}));

it("requires a joint to cross the selected regions and takes just one movement instruction", () => withPackSet(packs, () => {
  const { ctx, head, joint, hostId } = fixture();
  const before = head();
  const ledge = { ...regions[0], id: "ledge", minX: 4000, maxX: 4500, topZ: 500, topSlope: undefined };
  for (const regionIds of [["absent"], ["wall", "wall"]]) {
    expect(() => rc.constructionJoint(ctx, { id: "second", hostId, elevation: 900, regionIds })).toThrow(/region/i);
  }
  expect(() => rc.moveConstructionJoint(ctx, joint, { elevation: 750, deltaZ: 200 })).toThrow(/one/i);
  expect(head()).toBe(before);
  rc.updateConcreteStructure(ctx, hostId, { regions: [...regions, ledge] });
  expect(() => rc.constructionJoint(ctx, { id: "second", hostId, elevation: 900, regionIds: ["ledge"] })).toThrow(/region/i);
  expect(head().elements[joint]).toMatchObject({ rcJoint: { bounds2d: { maxXMm: 4000 } } });
}));

it("keeps a named flat pour, cut dimensions and joint elevations in model units through partial edits", () => withPackSet(packs, () => {
  const { ctx, head } = fixture();
  const slab = { ...regions[0], id: "plain", topSlope: undefined };
  const hostId = rc.concreteStructure(ctx, { name: "柱", nominalCover: 45, concreteGrade: "C32/40", regions: [slab], note: "new" });
  expect(hostId).toBe("rc-host-item");
  expect(() => rc.concreteStructure({ ...ctx, model: { levels: () => [] } }, {
    name: "Wall", nominalCover: 45, regions: [slab],
  })).toThrow(/\(none\)/);
  rc.updateConcreteStructure(ctx, hostId, { name: "Wall 2", note: "checked" });
  expect(head().elements[hostId]).toMatchObject({ rcSpec: { name: "Wall 2", concreteGrade: "C32/40", note: "checked" } });
  const id = rc.constructionJoint(ctx, { hostId, name: "Upper", elevation: m(1), note: "initial" });
  rc.moveConstructionJoint(ctx, id, { elevation: m(1.2), note: "raised" });
  expect(head().elements[id]).toMatchObject({ rcJoint: { elevationMm: 1200, note: "raised" } });
  rc.moveConstructionJoint(ctx, id, { kickerHeight: m(0.7) });
  const cut = rc.penetration(ctx, { hostId, regionId: slab.id, name: "pipe 2", throughAxis: "y", shape: "circle",
    centerU: 600, centerZ: 800, diameter: 160, note: "existing" });
  rc.updatePenetration(ctx, cut, { shape: "rectangle", name: "duct", centerZ: m(0.7), width: m(0.5), height: m(0.3), note: "revised" });
  expect(head().elements[cut]).toMatchObject({ rcPenetration: { shape: "rectangle", name: "duct", centerZMm: expect.closeTo(700, 8), widthMm: 500, heightMm: 300, note: "revised" } });
  expect(head().elements[cut]).not.toHaveProperty("rcPenetration.diameterMm");
  expect(head().elements[cut]).not.toHaveProperty("values.diameter_mm");
  expect(rc.structureSummary(ctx, hostId)).toMatchObject({ grossVolumeM3: 4.8, voidVolumeM3: 0.06, lowerPourVolumeM3: 1.09, upperPourVolumeM3: 3.65 });
}));

it("preserves optional steel attributes, taper, individual bar positions and notes through the script boundary", () => withPackSet(packs, () => {
  const { ctx, head, frame, hostId } = fixture();
  const dims = { A: m(1), B: m(0.5), C: 200, D: 250, E: 280, angleDeg: 35, closed: false };
  const id = rc.rebarSet(ctx, { hostId, barMark: "B2", markRange: "a-b", shapeCode: "26", diameter: 12, layer: "T1",
    steelGrade: "B500A", barSurface: "PLAIN", bendRadius: 40, cover: 35, dims, dimsEnd: { ...dims, A: m(1.5) },
    frame, count: 2, spacing: 150, inverted: true, lapWithMark: "B1", note: "initial" });
  expect(head().elements[id]).toMatchObject({ rcRebar: { steelGrade: "B500A", barSurface: "PLAIN", inverted: true,
    dims: { A: 1000, B: 500, C: 200, D: 250, E: 280, angleDeg: 35, closed: false }, dimsEnd: { A: 1500 } } });
  rc.updateRebarSet(ctx, id, { barMark: "B3", markRange: "A-B", shapeCode: "21", layer: "T2", bendRadius: 45,
    dimsEnd: { C: 400 }, inverted: false, lapWithMark: "B1", note: "changed" });
  rc.extendRebarSet(ctx, id, { count: 3, markRange: "A-C", note: "extended" });
  rc.moveRebarBars(ctx, id, [{ index: 0, delta: { x: 5, y: 10, z: 0 } }], "moved");
  rc.moveRebarBars(ctx, id, [{ index: 0, delta: { x: -3, y: 0, z: 2 } }]);
  expect(head().elements[id]).toMatchObject({ rcRebar: { barMark: "B3", markRange: "A-C", count: 3, inverted: false, layer: "T2",
    bendRadiusMm: 45, dimsEnd: { A: 1500, C: 400 }, barOverrides: [{ index: 0, deltaMm: { x: 2, y: 10, z: 2 } }] } });
  const extra = { id: "extra", absoluteOrigin: { x: 100, y: 200, z: m(1) } };
  rc.addRebarBars(ctx, id, { bars: [extra], note: "added", lapWithMark: "B1" });
  expect(() => rc.addRebarBars(ctx, id, { bars: [extra] })).toThrow(/already exists/);
  expect(() => rc.addRebarBars(ctx, id, { bars: [{ id: "other" }], lapWithMark: "B2" })).toThrow(/lap target/);
  rc.invertRebarLayout(ctx, id, { note: "flipped" });
  expect(head().elements[id]).toMatchObject({ rcRebar: { note: "flipped", inverted: true,
    extraBars: [{ id: "extra", absoluteOriginMm: { x: 100, y: 200, z: 1000 } }] } });
  expect(rc.bbsSchedule(ctx, { hostId })).toMatchObject({ totalBarCount: 6 });
}));

it("withholds damaged geometry, orphaned cuts and missing anchors instead of drawing them at the origin", () => withPackSet(packs, () => {
  const { head, hostId, joint, hole, bars } = fixture();
  const elements = head().elements;
  const view = { elements, levelId: "L1", scale: 50, detail: "fine", lookingUp: false, drawing: "view", connectedTo: () => null,
    floorMm: 0, cutStart: { x: 0, y: 0 }, axis: x, look: y, depthMm: 4000 } as const;
  const row = (id: string) => RC_ELEMENT_KINDS.find(r => r.kind === elements[id]!.kind)!;
  type Record = typeof elements[string];
  for (const [id, key] of [[hostId, "rcSpec"], [joint, "rcJoint"], [hole, "rcPenetration"], [bars, "rcRebar"]] as const) {
    const bad = { ...elements[id]!, [key]: {} } as Record;
    const kind = row(id);
    expect(kind.read!(elements[id]!)).toEqual({ ok: true });
    expect(kind.read!(bad)).toMatchObject({ ok: false });
    expect(kind.anchor!(bad)).toBeNull();
    expect(kind.tagText!(bad, elements)).toBeNull();
    expect(kind.shape!.points!(bad)).toEqual([]);
    if (kind.planGraphics) expect(kind.planGraphics(bad, view)).toBeNull();
    expect(kind.sectionGraphics!(bad, view)).toBeNull();
    if (kind.pickShape) expect(kind.pickShape(bad, elements)).toBeNull();
    if (kind.solid) expect(kind.solid(bad, view)).toBeNull();
    if (id === hostId) expect(RC_CLASS_SOLIDS[0]!.solids(bad, view)).toBeNull();
    if (id === bars) expect(kind.ifcAttributes!(bad, "IfcReinforcingBar")).toBeNull();
    expect(RC_IFC_RELATIONS[0]!.relations(bad, elements).relations).toEqual([]);
  }
  for (const id of [joint, hole]) expect(row(id).sectionGraphics!(elements[id]!, { ...view, elements: {} })).toBeNull();
  const spec = decodeConcreteStructure(elements[hostId])!;
  const reg = spec.regions[0]!;
  const brokenSlope = concreteStructureRecord({ ...spec, regions: [{ ...reg, topSlope: { axis: "x", startZMm: NaN, endZMm: 2500 } }] });
  const fallback = row(hostId).sectionGraphics!(brokenSlope, view)![0]!.graphic;
  expect(fallback.form === "polyline" && fallback.points.slice(2).map(p => p.y)).toEqual([reg.topZMm, reg.topZMm]);
  const collapsed = concreteStructureRecord({ ...spec, regions: [{ ...reg, maxXMm: 0 }] });
  expect(row(hostId).solid!(collapsed, view)).toBeNull();
  expect(RC_CLASS_SOLIDS[0]!.solids(collapsed, view)).toBeNull();
  const noPlan = concreteStructureRecord({ ...spec, regions: [{ ...reg, minXMm: Infinity }] });
  expect(row(hostId).anchor!(noPlan)).toBeNull();
  expect(row(hostId).shape!.points!(noPlan)).toEqual([]);
  const pen = decodePenetration(elements[hole])!;
  for (const shape of ["circle", "rectangle"] as const) {
    const missing = penetrationRecord({ ...pen, shape, diameterMm: undefined });
    expect(row(hole).sectionGraphics!(missing, view)).toBeNull();
    expect(row(hole).tagText!(missing, elements)).toBeNull();
  }
  const b = decodeRebarSet(elements[bars])!.spec;
  const empty = rebarSetRecord({ ...b, count: 0 });
  expect(row(bars).solid!(empty, view)).toBeNull();
  expect(row(bars).shape!.points!(empty)).toEqual([]);
  expect(row(bars).anchor!(empty)).toMatchObject({ x: b.frame.originMm.x, y: b.frame.originMm.y });
  const point = rebarSetRecord(b, "L1", 1, [{ radiusMm: 8, pointsMm: [x] }]);
  expect(row(bars).planGraphics!(point, view)).toEqual([]);
  expect(row(bars).sectionGraphics!(point, view)).toEqual([]);
}));

it("projects both tunnel axes, joint extents, bar marks and wall roles in plan and section", () => withPackSet(packs, () => {
  const { head, hostId, joint, hole, bars } = fixture();
  const elements = head().elements;
  const view = { elements, levelId: "L1", scale: 50, detail: "fine", lookingUp: false, drawing: "view", connectedTo: () => null,
    floorMm: 0, cutStart: { x: 0, y: -50 }, axis: x, look: y, depthMm: 4000 } as const;
  const row = (id: string) => RC_ELEMENT_KINDS.find(r => r.kind === elements[id]!.kind)!;
  const spec = decodeConcreteStructure(elements[hostId])!, reg = spec.regions[0]!;
  const opaque = concreteStructureRecord({ ...spec, translucent: false });
  expect(row(hostId).pickShape!(opaque, elements)).toMatchObject({ form: "outline", points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 400 }, { x: 0, y: 400 }] });
  expect(RC_CLASS_SOLIDS[0]!.solids(opaque, view)![0]!.look).toBe("solid");
  expect(row(hostId).sectionGraphics!(opaque, view)).toMatchObject([{ graphic: { pen: "medium" } }]);
  for (const role of ["wingwall", "culvert_wall", "cutoff_toe", "footing"] as const) {
    const el = concreteStructureRecord({ ...spec, regions: [{ ...reg, role }] });
    const ink = row(hostId).planGraphics!(el, view)![0]!;
    expect(ink).toMatchObject({ pen: role.endsWith("wall") ? "cut" : "medium" });
    if (role === "cutoff_toe") expect(ink).toHaveProperty("dash", "dashed");
  }
  const unrestricted = constructionJointRecord({ ...decodeConstructionJoint(elements[joint])!, regionIds: [] });
  expect(row(joint).sectionGraphics!(unrestricted, view)).toHaveLength(2);
  const pen = decodePenetration(elements[hole])!;
  for (const throughAxis of ["x", "y"] as const) {
    const el = penetrationRecord({ ...pen, throughAxis, centerUMm: 200, bounds2d: undefined });
    const pt = throughAxis === "x" ? { x: 0, y: 200 } : { x: 200, y: 0 };
    expect(row(hole).shape!.points!(el)).toEqual([pt]);
    expect(row(hole).anchor!(el)).toEqual(pt);
    expect(row(hole).planGraphics!(el, view)).toBeNull();
  }
  const duct = penetrationRecord({ ...pen, throughAxis: "x", centerUMm: 200, shape: "rectangle", widthMm: 200, heightMm: 350 });
  expect(row(hole).anchor!(duct)).toEqual({ x: 2000, y: 200 });
  expect(row(hole).tagText!(duct, elements)).toContain("200×350");
  expect(row(hole).sectionGraphics!(duct, view)).toMatchObject([{ graphic: { form: "line" } }, { graphic: { form: "line" } }]);
  const b = decodeRebarSet(elements[bars])!.spec;
  const tie = rebarSetRecord({ ...b, shapeCode: "51", markRange: "1-4" }, "L1", 1, [{ radiusMm: 8, pointsMm: [x, z] }]);
  expect(row(bars).ifcAttributes!(tie, "IfcBeam")).toBeNull();
  expect(row(bars).ifcPredefinedType!(tie, { ...RC_CLASSES[3]!, source: "provider:rc" })).toMatchObject({ predefinedType: "LIGATURE" });
  expect(row(bars).tagText!(tie, elements)).toContain("1 B16 B1(1-4)");
  expect(row(bars).sectionGraphics!(tie, { ...view, cutStart: { x: 0, y: 0 } })).toMatchObject([{ graphic: { form: "polyline" } }]);
}));
