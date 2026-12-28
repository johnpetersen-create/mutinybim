/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type Level } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource } from "@permitzip/bim-ifc";
import { PackSet, runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ImportProduct, ImportRuleContext } from "@permitzip/bim-pack/runtime";
import { concreteImport } from "../src/ifc-concrete";
import { RC_IFC_IMPORT_RULES, decodeRebarSet, buildBbsSchedule, RC_COMMAND, RC_LINT, RC_PACK } from "../src";

const packs = PackSet.create([RC_PACK]);
const level: Level = { id: asElementId("lv"), kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('quarter-turn.ifc','2026-12-16T00:00:00',('QC'),('QC'),'QC','QC','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2,#1));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#7=IFCPROJECT('0000000000000000000001',$,'QC',$,$,$,$,(#6),#3);
#8=IFCLOCALPLACEMENT($,#5);
#9=IFCBUILDINGSTOREY('0000000000000000000004',$,'Level 1',$,$,#8,$,$,.ELEMENT.,0.);
#20=IFCCIRCLE(#5,1004.);
#21=IFCTRIMMEDCURVE(#20,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.5707963267948966)),.T.,.PARAMETER.);
#22=IFCSWEPTDISKSOLID(#21,8.,$,$,$);
#23=IFCSHAPEREPRESENTATION(#6,'Body','AdvancedSweptSolid',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCREINFORCINGBAR('0000000000000000000008',$,'B16',$,$,#8,#24,'B16','B500B',16.,$,$,.MAIN.,.TEXTURED.);
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000009',$,$,$,(#25),#9);
ENDSEC;
END-ISO-10303-21;`;
const read = (text: string) => importIfc(text, {
  model: { modelId: "rc-arc", revision: asRevision(0), elements: { [level.id]: level }, connections: [], settings: DEFAULT_SETTINGS },
  sourceId: "rc", label: "B16", referenceId: "r", sourceKey: "rc", disciplines: ["structure"],
});
function modelFor(text: string) {
  const { records } = read(text);
  return {
    modelId: "rc-arc", revision: asRevision(0), connections: [], settings: DEFAULT_SETTINGS,
    elements: { [level.id]: level, ...Object.fromEntries(records.map(r => [r.id, r])) },
  };
}

it("keeps an imported quarter circle above the 1575 mm cutting threshold", () => {
  withPackSet(packs, () => {
    const schedule = buildBbsSchedule(modelFor(file).elements);
    expect(schedule.rows).toMatchObject([{
      exactMeanLengthMm: 1577.1, bs8666CutLengthMm: 1600, totalLengthM: 1.577, totalMassKg: 2.489,
    }]);
  });
});

it.each([39, 40])("checks the inside radius of a B16 arc with %i mm centreline radius", (radius) => {
  withPackSet(packs, () => {
    const model = modelFor(file.replace("#5,1004.", "#5," + radius + "."));
    const findings = runPackLint(model, packs).filter(f => f.rule === RC_LINT.minBendRadius);
    expect(findings).toHaveLength(radius === 39 ? 1 : 0);
  });
});

it("does not count the 1044 mm display chord of a curved bar as a straight splice", () => {
  withPackSet(packs, () => {
    const model = modelFor(file.replace("#5,1004.", "#5,4000."));
    const angle = Math.PI / 24;
    const result = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: RC_COMMAND.placeRebarSet, id: "lap", levelId: "lv", barMark: "B2", lapWithMark: "B16",
      shapeCode: "00", diameterMm: 16, layer: "T2", coverMm: 55, dims: { A: 1000 }, count: 1, spacingMm: 100,
      frame: {
        originMm: { x: 4000, y: 0, z: 30 }, uAxis: { x: -Math.sin(angle), y: Math.cos(angle), z: 0 },
        vAxis: { x: 0, y: 0, z: 1 }, distributionAxis: { x: Math.cos(angle), y: Math.sin(angle), z: 0 },
      },
    } as unknown as Command));
    if (!result.ok) throw new Error(JSON.stringify(result));
    const findings = runPackLint(result.model, packs).filter(f => f.rule === RC_LINT.lapLength);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.message).toMatch(/by only 0(?:\.0+)?(?: mm|")/);
  });
});

it("withholds a set with an unsupported sibling instead of scheduling only the readable bar", () => {
  withPackSet(packs, () => {
    const mixed = file.replace("(#22));", "(#22,#27));\n#27=IFCBOUNDINGBOX(#4,1000.,1000.,16.);");
    expect(buildBbsSchedule(modelFor(mixed).elements).rows).toHaveLength(0);
  });
});

it.each(["#27", "#22,#27", "#27,#22"])("keeps a reinforcing set with a bore linked (%s)", (items) => {
  withPackSet(packs, () => {
    const hollow = file
      .replace("#23=IFCSHAPEREPRESENTATION", "#27=IFCSWEPTDISKSOLID(#21,8.,6.,$,$);\n#23=IFCSHAPEREPRESENTATION")
      .replace("AdvancedSweptSolid',(#22)", "AdvancedSweptSolid',(" + items + ")");
    expect(read(hollow).report).toMatchObject({ converted: 0, stayLinked: 1 });
    expect(buildBbsSchedule(modelFor(hollow).elements).rows).toEqual([]);
  });
});

it("keeps a falsely closed composite bar linked without scheduling any sibling paths", () => {
  withPackSet(packs, () => {
    const composite = file.replace("#22=IFCSWEPTDISKSOLID(#21", `#27=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#21);
#28=IFCCOMPOSITECURVE((#27),.F.);
#29=IFCSWEPTDISKSOLID(#21,8.,$,$,$);
#22=IFCSWEPTDISKSOLID(#28`);
    for (const items of ["#22", "#22,#29", "#29,#22"]) {
      const source = composite.replace("AdvancedSweptSolid',(#22)", `AdvancedSweptSolid',(${items})`);
      expect(read(source).report).toMatchObject({ converted: 0, stayLinked: 1 });
      expect(buildBbsSchedule(modelFor(source).elements)).toMatchObject({ rows: [], totalMassKg: 0 });
    }
    const open = composite.replace(".CONTINUOUS.", ".DISCONTINUOUS.");
    expect(buildBbsSchedule(modelFor(open).elements).totalMassKg).toBe(2.489);
  });
});

it("keeps a swept bar with a separate cut out of the steel schedule", () => {
  withPackSet(packs, () => {
    // The opening crosses the quarter circle at 45 degrees, near (710, 710, 0).
    const cut = file.replace("ENDSEC;\nEND-ISO", `#27=IFCCARTESIANPOINT((710.,710.,-40.));
#28=IFCAXIS2PLACEMENT3D(#27,$,$);
#29=IFCDIRECTION((0.,0.,1.));
#30=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,80.,80.);
#31=IFCEXTRUDEDAREASOLID(#30,#28,#29,80.);
#32=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#31));
#33=IFCPRODUCTDEFINITIONSHAPE($,$,(#32));
#34=IFCOPENINGELEMENT('0000000000000000000034',$,'Cut',$,$,#8,#33,$,.OPENING.);
#35=IFCRELVOIDSELEMENT('0000000000000000000035',$,$,$,#25,#34);
ENDSEC;
END-ISO`);
    expect(read(cut).report).toMatchObject({ converted: 0, stayLinked: 1 });
    expect(buildBbsSchedule(modelFor(cut).elements)).toMatchObject({ rows: [], totalMassKg: 0 });
    expect(buildBbsSchedule(modelFor(file).elements).totalMassKg).toBe(2.489);
  });
});

it("keeps an inconsistent diameter out of both the bar mark and the scheduled quantity", () => {
  withPackSet(packs, () => {
    const absent = file.replace("'B500B',16.", "'B500B',$");
    for (const source of [
      file.replace("'B500B',16.", "'B500B',32."),
      file.replace("'B500B',16.", "'B500B',0."),
      file.replace("'B500B',16.", "'B500B',-2."),
      ...["#22,#27", "#27,#22"].map(items => absent
        .replace("#23=IFCSHAPEREPRESENTATION", "#27=IFCSWEPTDISKSOLID(#21,6.,$,$,$);\n#23=IFCSHAPEREPRESENTATION")
        .replace("AdvancedSweptSolid',(#22)", "AdvancedSweptSolid',(" + items + ")")),
    ]) {
      expect(read(source).report).toMatchObject({ converted: 0, stayLinked: 1 });
      expect(buildBbsSchedule(modelFor(source).elements)).toMatchObject({ rows: [], totalMassKg: 0 });
    }
    expect(buildBbsSchedule(modelFor(absent).elements).rows).toMatchObject([{ diameterMm: 16, totalMassKg: 2.489 }]);
  });
});

it("checks mapped levels and keeps closed meshes and unnamed bars schedulable without native parameter sets", () => {
  const input = readIfcSource(file, { sourceId: "rc", label: "B16", disciplines: ["structure"] }).products[0]!;
  const convert = RC_IFC_IMPORT_RULES[0]!.convert;
  const context = {
    level: () => level, idFor: asElementId, partition: () => ({ level: level.name, discipline: "structure" }),
    provenance: (p: ImportProduct) => ({ source: "rc", ifcGlobalId: p.sourceId }),
  } as unknown as ImportRuleContext;
  expect(convert(input, { ...context, level: () => null })).toMatchObject({ ok: false, reason: expect.stringMatching(/storey/) });
  const disk = { radiusMm: 8, closed: true, pointsMm: [
    { x: 0, y: 0, z: 10 }, { x: 200, y: 0, z: 10 }, { x: 200, y: 200, z: 10 }, { x: 0, y: 200, z: 10 },
  ] };
  const geometry = { ...input.geometry, sweptDisks: [disk] };
  const mesh = { ...input, entity: "IfcReinforcingMesh", geometry, tag: null, name: "Mesh 1",
    properties: { IfcReinforcingMesh: { SteelGrade: "  " }, MutinyBIM_Element: { Layer: "T2" } } };
  const result = convert(mesh, context);
  if (!result.ok) throw Error(result.reason);
  expect(decodeRebarSet(result.records[0])).toMatchObject({
    spec: { barMark: "Mesh 1", dims: { closed: true }, layer: "T2" }, importedPaths: [disk],
  });
  expect(decodeRebarSet(result.records[0])?.spec.steelGrade).toBeUndefined();
  const unnamed = convert({ ...mesh, properties: {}, name: null }, context);
  if (!unnamed.ok) throw Error(unnamed.reason);
  expect(decodeRebarSet(unnamed.records[0])!.spec.barMark).toBe(input.sourceId.slice(0, 12));
  expect(concreteImport.convert({ ...mesh, entity: "IfcCivilElement", objectType: "CONCRETE_STRUCTURE",
    properties: { MutinyBIM_Parameters: { "mutiny.host_key": "host" } },
    geometry: { ...geometry, unread: "a mesh", meshes: [{ indices: [0, 1, 2], positionsMm: [0, 0, 0, 1, 0, 0, 0, 1, 0] }] },
  }, context)).toMatchObject({ ok: false, reason: expect.stringMatching(/complete body/) });
});

it("translates a foreign trimmed circle in 3D without turning it into chords or losing its cut on save", () =>
  withPackSet(packs, () => {
    const model = modelFor(file);
    const id = buildBbsSchedule(model.elements).rows[0]!.elementId;
    const original = decodeRebarSet(model.elements[id])!.importedPaths![0]!;
    const moved = executeCommand(model, { type: RC_COMMAND.moveRebarBars, id,
      moves: [{ index: 0, deltaMm: { x: 25, y: -50, z: 75 } }] } as unknown as Command);
    if (!moved.ok) throw Error(moved.error.message);
    const path = decodeRebarSet(moved.model.elements[id])!.importedPaths![0]!;
    expect(path.arcs).toHaveLength(1);
    expect(path.arcs).toEqual(original.arcs);
    expect(path.pointsMm).toEqual(original.pointsMm.map(p => ({ x: p.x + 25, y: p.y - 50, z: p.z + 75 })));
    const text = exportIfc({ model: moved.model, project: { id: "p", name: "P" }, timeStamp: "2026-12-01T00:00:00Z" }).text;
    expect(text).toContain("IFCARCINDEX");
    const saved = modelFor(text);
    const row = buildBbsSchedule(saved.elements).rows[0]!;
    expect(row).toMatchObject({ exactMeanLengthMm: 1577.1, bs8666CutLengthMm: 1600, totalMassKg: 2.489 });
    expect(decodeRebarSet(saved.elements[row.elementId])!.importedPaths![0]!.pointsMm[0]).toEqual({ x: 1029, y: -50, z: 75 });
  }));
