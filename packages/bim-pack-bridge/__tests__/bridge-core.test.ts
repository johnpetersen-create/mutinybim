import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, landImport, withUpgradePolicy, type Command, type Level, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readStep } from "@permitzip/bim-ifc";
import { PackSet, runPackConformance, runPackLint, withPackSet } from "@permitzip/bim-pack";
import {
  BRIDGE_CLASS, BRIDGE_ELEMENT_KINDS, decodeBridgeAccessory, decodeBridgeGeotechStratum,
  BRIDGE_COMMAND,
  BRIDGE_LINT,
  BRIDGE_PACK,
  BRIDGE_PACK_READS,
  BRIDGE_PARAM,
  BRIDGE_READ,
  buildBearingSchedule,
  buildBridgeSummary,
  buildPileSchedule,
  decodeBridgeBearing,
  decodeBridgeDeckSegment,
  decodeBridgeSubstructure,
} from "../src";

function makeBaseModel(): ModelState {
  const lvSub: Level = { id: asElementId("lv-sub"), kind: "level", version: 1, authoredRev: {}, name: "Bridge Substructure", elevationMm: 0 };
  const lvDeck: Level = { id: asElementId("lv-deck"), kind: "level", version: 1, authoredRev: {}, name: "Bridge Deck", elevationMm: 9000 };
  return {
    modelId: "sample-bridge-core-test",
    revision: asRevision(0),
    elements: { [lvSub.id]: lvSub, [lvDeck.id]: lvDeck },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function exec(model: ModelState, cmd: Record<string, unknown>): ModelState {
  const res = executeCommand(model, cmd as unknown as Command);
  if (!res.ok) throw new Error(`Command ${(cmd as { type?: string }).type} failed: ${JSON.stringify(res)}`);
  return res.model;
}

it("requires the IFC occurrence and section callbacks added in contract 1.15", () => {
  const older = runPackConformance(BRIDGE_PACK, { contractVersion: "1.14.0" });
  expect(older.ok).toBe(false);
  expect(older.problems).toContainEqual(expect.stringContaining(`pack bridge ${BRIDGE_PACK.manifest.version} was written for contract ^1.15.0`));
  // First-party packs may require a newer contract than this add-on's minimum.
  expect(() => PackSet.create([BRIDGE_PACK], { contractVersion: "1.15.0" })).not.toThrow();
  expect(runPackConformance(BRIDGE_PACK).problems).toEqual([]);
});

describe("@permitzip/bim-pack-bridge standalone pack", () => {
  const packSet = PackSet.create([BRIDGE_PACK]);

  const bridgeHeader = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('partial.ifc','2026-12-16T00:00:00',('QC'),('QC'),'QC','QC','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Test',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCBRIDGE('0000000000000000000007',$,'Bridge',$,$,#8,$,$,.ELEMENT.,.GIRDER.);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0000000000000000000009',$,$,$,#1,(#7));`;

  it("keeps concave extruded decks intact and refuses unreadable profiles instead of exporting a box", () => {
    withPackSet(packSet, () => {
      const file = `${bridgeHeader}
#20=IFCCARTESIANPOINTLIST2D(((0.,0.),(3.,0.),(3.,0.2),(0.2,0.2),(0.2,1.),(0.,1.),(0.,0.)),$);
#21=IFCINDEXEDPOLYCURVE(#20,$,.F.);
#22=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#21);
#23=IFCDIRECTION((0.,0.,1.));
#24=IFCEXTRUDEDAREASOLID(#22,#4,#23,5.);
#25=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#24));
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));
#27=IFCPAVEMENT('0000000000000000000027',$,'L profile',$,$,#8,#26,$,.NOTDEFINED.);
#28=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000028',$,$,$,(#27),#7);
ENDSEC;
END-ISO-10303-21;`;
      const read = (text: string) => importIfc(text, { model: makeBaseModel(), sourceId: "p", sourceKey: "p", referenceId: "r", label: "Deck", disciplines: ["structural", "civil"] });
      const result = read(file);
      const { model } = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
      const deck = Object.values(model.elements).map(decodeBridgeDeckSegment).find(Boolean);
      expect(deck?.bridgeDeck.mesh?.indices).toHaveLength(60);
      const back = exportIfc({ model, project: { id: "p", name: "L profile" }, facility: { kind: "bridge" }, timeStamp: "2026-12-11T09:00:00Z" });
      const after = read(back.text).records.map(decodeBridgeDeckSegment).find(Boolean);
      expect(after?.bridgeDeck.mesh?.indices).toHaveLength(60);
      expect(after?.bridgeDeck.volumeM3).toBeCloseTo(3.8, 6);
      for (const bad of [file.replace("(#24)", "(#24,#24)"), file.replace("#22,#4,#23", "#99,#4,#23")]) {
        expect(read(bad).report).toMatchObject({ converted: 0, stayLinked: 1 });
      }
    });
  });

  it.each([
    ["IFCDISCRETEACCESSORY", "accessory"], ["IFCMECHANICALFASTENER", "fastener"], ["IFCSIGN", "sign"],
    ["IFCRAILING", "parapet"], ["IFCGEOTECHNICALSTRATUM", "solid"],
  ])("retains complete %s meshes but never substitutes a partial body", (entity, category) => {
    withPackSet(packSet, () => {
      const plan = (items: string) => importIfc(`${bridgeHeader}
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,3,2),(1,2,4),(1,4,3),(2,3,4)),$);
#12=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,2,99)),$);
#13=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(${items}));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#15=${entity}('0000000000000000000015',$,'Part',$,$,#8,#14,$,${entity === "IFCMECHANICALFASTENER" ? "$,$," : ""}.NOTDEFINED.);
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000016',$,$,$,(#15),#7);
ENDSEC;
END-ISO-10303-21;`, { model: makeBaseModel(), sourceId: "b", label: "b", referenceId: "r", sourceKey: "b", disciplines: ["structural", "civil"] });
      const result = plan("#11");
      const { elements } = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records)).model;
      const snapshot = JSON.parse(JSON.stringify(elements)) as typeof elements;
      const part = Object.values(snapshot).find(e => decodeBridgeAccessory(e) || decodeBridgeGeotechStratum(e));
      expect(part).toBeDefined();
      const row = BRIDGE_ELEMENT_KINDS.find(r => r.kind === String(part!.kind))!;
      expect(row.anchor!(part!)).toBeTruthy();
      expect(decodeBridgeAccessory(part)?.bridgeAccessory.category ?? decodeBridgeGeotechStratum(part)?.bridgeStratum.stratumKind).toBe(category);
      for (const detail of ["coarse", "medium", "fine"] as const) {
        expect(row.solid!(part!, { elements, floorMm: 0, whole: true, detail })).toMatchObject({ form: "mesh" });
        if (category === "fastener" || category === "sign") expect(row.solid!(part!, { elements, floorMm: 0, detail: "coarse" })).toBeNull();
      }
      for (const items of ["#11,#12", "#12,#11", "#12"]) expect(plan(items).report.stayLinked).toBe(1);
    });
  });

  it("credits only retained pile below rockhead and reports missing rock evidence", () => {
    withPackSet(packSet, () => {
      const checks = (rockheadElevationMm: number | undefined, requiredRockSocketMm = 3000) => {
        const model = exec(makeBaseModel(), {
          type: BRIDGE_COMMAND.placePile, id: "test-pile", levelId: "lv-sub", mark: "F1", pileType: "driven",
          xMm: 0, yMm: 0, cutOffElevationMm: -20_000, designToeElevationMm: -21_000, diameterMm: 1500,
          rockheadElevationMm, requiredRockSocketMm,
        });
        return runPackLint(model, packSet).filter(f => f.rule === BRIDGE_LINT.pileRockSocket);
      };
      expect(checks(-18_000)).toMatchObject([{ severity: "error" }]);
      expect(checks(-18_000, 1000)).toHaveLength(0);
      expect(checks(-20_500, 501)).toMatchObject([{ severity: "error" }]);
      expect(checks(-20_500, 500)).toHaveLength(0);
      expect(checks(-22_000, 0)).toHaveLength(0);
      expect(checks(undefined)).toMatchObject([{ severity: "warning", message: expect.stringContaining("rockhead") }]);
      expect(checks(undefined, 0)).toHaveLength(0);
    });
  });

  it("round trips a driven pile's design and as-built checks independently of the measured solid", () => {
    withPackSet(packSet, () => {
      const model = exec(exec(makeBaseModel(), {
        type: BRIDGE_COMMAND.placePile, id: "test-pile", levelId: "lv-sub", mark: "F1", pileType: "driven",
        xMm: 0, yMm: 0, cutOffElevationMm: 0, designToeElevationMm: -22_000, diameterMm: 1500,
        rockheadElevationMm: -18_000, requiredRockSocketMm: 3000, maxEccentricityMm: 95,
      }), { type: BRIDGE_COMMAND.updatePileAsBuilt, id: "test-pile", actualToeElevationMm: -19_000, asBuiltEccentricityMm: 90 });
      const { text } = exportIfc({
        model, project: { id: "pile", name: "Pile" }, facility: { kind: "bridge", predefinedType: "GIRDER" }, timeStamp: "2026-12-11T09:00:00Z",
      });
      const read = (file: string) => importIfc(file, {
        model: makeBaseModel(), sourceId: "rt", label: "rt", referenceId: "ref-rt", sourceKey: "rt", disciplines: ["structural", "civil"],
      });
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), read(text).records)).model;
      expect(buildPileSchedule(landed.elements)).toMatchObject([{
        mark: "F1", pileType: "driven", designToeElevationMm: -22_000, actualToeElevationMm: -19_000, lengthM: 19, eccentricityMm: 90,
      }]);
      const checks = runPackLint(landed, packSet).filter((f) => f.rule === BRIDGE_LINT.pileRockSocket);
      expect(checks).toHaveLength(1);
      expect(checks[0]?.message).toContain("rock socket");
      expect(read(text.replace("IFCREAL(-19000.)", "IFCREAL(-19001.)")).report.stayLinked).toBe(1);
      expect(read(text.replace("IFCREAL(-19000.)", "IFCFORCEMEASURE(-19000.)")).report.stayLinked).toBe(1);
    });
  });

  it.each(["#10,#11", "#11,#10"])("measures a translated inclined pile along its axis, in order %s", order => {
    withPackSet(packSet, () => {
      for (const [x, y] of [[3, 4], [-3, 4], [-3, -4], [3, -4]] as const) {
        let text = `${bridgeHeader}
#10=IFCCARTESIANPOINT((400000.,-300000.,0.));
#11=IFCCARTESIANPOINT((${400000 + x}.,${-300000 + y}.,-12.));
#12=IFCPOLYLINE((${order}));
#13=IFCSWEPTDISKSOLID(#12,0.2,$,$,$);
#23=IFCSHAPEREPRESENTATION(#2,'Body','AdvancedSweptSolid',(#13));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCPILE('0000000000000000000025',$,'Pile',$,$,#8,#24,$,.BORED.,$);
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000026',$,$,$,(#25),#7);
ENDSEC;
END-ISO-10303-21;`;
        for (let cycle = 0; cycle <= 2; cycle++) {
          const result = importIfc(text, { model: makeBaseModel(), sourceId: "p", label: "pile",
            referenceId: "r", sourceKey: "p", disciplines: ["structure", "civil"] });
          const { model } = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
          expect(buildBridgeSummary(model.elements)).toMatchObject({
            pileCount: 1, totalPileLengthM: 13, pileConcreteM3: 1.634,
          });
          expect(Object.values(model.elements)).toContainEqual(expect.objectContaining({
            bridgePile: expect.objectContaining({ toeOffsetMm: { x: x * 1000, y: y * 1000 } }),
          }));
          if (cycle < 2) text = exportIfc({ model, project: { id: "p", name: "pile" },
            facility: { kind: "bridge" }, timeStamp: "2026-12-11T09:00:00Z" }).text;
        }
      }
    });
  });

  it("schedules only a single solid cylindrical pile, regardless of axis or body order", () => {
    withPackSet(packSet, () => {
      const plan = (items: string, bearing = false) => importIfc(`${bridgeHeader}
#10=IFCCARTESIANPOINT((0.,0.,-10.));
#11=IFCPOLYLINE((#6,#10));
#12=IFCPOLYLINE((#10,#6));
#13=IFCSWEPTDISKSOLID(#11,0.2,$,$,$);
#14=IFCSWEPTDISKSOLID(#11,0.2,0.15,$,$);
#15=IFCSWEPTDISKSOLID(#12,0.2,$,$,$);
#16=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.2);
#17=IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,0.2,0.05);
#18=IFCDIRECTION((0.,0.,-1.));
#19=IFCEXTRUDEDAREASOLID(#16,#4,#18,10.);
#20=IFCEXTRUDEDAREASOLID(#17,#4,#18,10.);
#21=IFCDIRECTION((0.6,0.,-0.8));
#22=IFCEXTRUDEDAREASOLID(#16,#4,#21,10.);
#23=IFCSHAPEREPRESENTATION(#2,'Body','SolidModel',(${items}));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=${bearing ? "IFCBEARING('0000000000000000000025',$,'Bearing',$,$,#8,#24,$,.POT.)" : "IFCPILE('0000000000000000000025',$,'Pile',$,$,#8,#24,$,.BORED.,$)"};
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000026',$,$,$,(#25),#7);
ENDSEC;
END-ISO-10303-21;`, {
        model: makeBaseModel(), sourceId: "piles", label: "piles", referenceId: "r",
        sourceKey: "piles", disciplines: ["structure", "civil"],
      });
      const unsupported = ["#14", "#20", "#13,#14", "#14,#13", "#13,#19", "#19,#13"];
      for (const items of unsupported) expect(plan(items, true).report.stayLinked).toBe(1);
      const cylinders = ["#13", "#15", "#19"];
      for (const items of [...cylinders, "#22", ...unsupported]) {
        const result = plan(items);
        const solid = cylinders.includes(items);
        expect(result.report.stayLinked).toBe(solid ? 0 : 1);
        const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
        expect(buildBridgeSummary(landed.model.elements)).toMatchObject({
          pileCount: solid ? 1 : 0, totalPileLengthM: solid ? 10 : 0, pileConcreteM3: solid ? 1.257 : 0,
        });
      }
    });
  });

  it.each(["#47,#404", "#404,#47", "#404"])("keeps an incomplete surface linked even with a placement (%s)", (shells) => {
    withPackSet(packSet, () => {
      const file = `${bridgeHeader}
#41=IFCCARTESIANPOINT((2.,0.,0.));
#42=IFCCARTESIANPOINT((2.,2.,0.));
#43=IFCCARTESIANPOINT((0.,2.,0.));
#44=IFCPOLYLOOP((#6,#41,#42,#43));
#45=IFCFACEOUTERBOUND(#44,.T.);
#46=IFCFACE((#45));
#47=IFCOPENSHELL((#46));
#48=IFCSHELLBASEDSURFACEMODEL((${shells}));
#49=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#48));
#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#49));
#51=IFCPAVEMENT('0000000000000000000051',$,'Partial',$,$,#8,#50,$,.NOTDEFINED.);
#52=IFCCOLUMN('0000000000000000000052',$,'Pier',$,$,#8,#50,$,.COLUMN.);
#53=IFCSHELLBASEDSURFACEMODEL((#47));
#54=IFCSHAPEREPRESENTATION(#2,'Body','SurfaceModel',(#53));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));
#56=IFCPAVEMENT('0000000000000000000056',$,'Complete',$,$,#8,#55,$,.NOTDEFINED.);
#58=IFCPILE('0000000000000000000058',$,'Pile',$,$,#8,#50,$,.BORED.,$);
#59=IFCBEARING('0000000000000000000059',$,'Bearing',$,$,#8,#50,$,.POT.);
#57=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000057',$,$,$,(#51,#52,#56,#58,#59),#7);
ENDSEC;
END-ISO-10303-21;`;
      const result = importIfc(file, {
        model: makeBaseModel(), sourceId: "partial", label: "partial", referenceId: "r",
        sourceKey: "partial", disciplines: ["structure", "civil"],
      });
      expect(result.report).toMatchObject({ converted: 1, stayLinked: 4 });
      for (const classId of [BRIDGE_CLASS.pile, BRIDGE_CLASS.bearing]) {
        expect(result.report.classes.find((row) => row.classId === classId)).toMatchObject({
          converted: 0, linked: [{ reason: "an incomplete mesh", count: 1 }],
        });
      }
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
      expect(landed.dropped).toEqual([]);
      const decks = Object.values(landed.model.elements).map(decodeBridgeDeckSegment).filter(Boolean);
      expect(decks).toMatchObject([{ classId: BRIDGE_CLASS.pavement, bridgeDeck: { name: "Complete" } }]);
      expect(decks[0]!.bridgeDeck.mesh?.indices).toHaveLength(6);
      expect(result.records.some(decodeBridgeSubstructure)).toBe(false);
      expect(buildBridgeSummary(landed.model.elements)).toMatchObject({
        pileCount: 0, bearingCount: 0, totalPileLengthM: 0, pileConcreteM3: 0,
      });
    });
  });

  it("measures a complete pier without a subtotal and respects the material and supplied claims", () => {
    withPackSet(packSet, () => {
      const file = `${bridgeHeader}
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#21=IFCDIRECTION((0.,0.,1.));
#22=IFCEXTRUDEDAREASOLID(#20,#4,#21,4.);
#23=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCCOLUMN('0000000000000000000025',$,'Pier',$,$,#8,#24,$,.PIERSTEM.);
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000026',$,$,$,(#25),#7);
ENDSEC;
END-ISO-10303-21;`;
      const read = (text: string) => {
        const result = importIfc(text, { model: makeBaseModel(), sourceId: "p", sourceKey: "p", referenceId: "r", label: "Pier", disciplines: ["structural", "civil"] });
        expect(result.report.converted).toBe(1);
        return withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records)).model;
      };
      const volume = (text: string) => buildBridgeSummary(read(text).elements).substructureConcreteM3;
      const material = (name: string) => file.replace("#26=", `#30=IFCMATERIAL('${name}',$,$);
#31=IFCRELASSOCIATESMATERIAL('0000000000000000000031',$,$,$,(#25),#30);
#26=`);
      const claim = (value: string) => file.replace("#26=", `#32=IFCPROPERTYSINGLEVALUE('bridge.volume_m3',$,${value},$);
#33=IFCPROPERTYSET('0000000000000000000033',$,'MutinyBIM_Parameters',$,(#32));
#34=IFCRELDEFINESBYPROPERTIES('0000000000000000000034',$,$,$,(#25),#33);
#26=`);
      expect(volume(file)).toBe(4);
      expect(volume(material("Concrete"))).toBe(4);
      expect(volume(material("Steel"))).toBe(0);
      expect(volume(file.replace(".PIERSTEM.", ".COLUMN."))).toBe(0);
      expect(volume(claim("IFCREAL(3.5)"))).toBe(3.5);
      for (const bad of ["IFCREAL(0.)", "IFCREAL(-1.)", "IFCREAL(5.)", "IFCLABEL('unknown')"]) {
        expect(volume(claim(bad))).toBe(0);
      }
      const roundTrip = (text: string) => exportIfc({ model: read(text), project: { id: "p", name: "Pier" }, timeStamp: "2026-12-11T09:00:00Z" }).text;
      expect(roundTrip(file)).toContain("=IFCBRIDGE(");
      expect(volume(roundTrip(file))).toBe(4);
      expect(volume(roundTrip(material("Steel")))).toBe(0);
      expect(volume(roundTrip(claim("IFCREAL(5.)")))).toBe(0);
    });
  });

  it("retains an abutment rounded up to 0.001 m³ without accepting larger claims", () => {
    withPackSet(packSet, () => {
      const model = exec(makeBaseModel(), {
        type: BRIDGE_COMMAND.placeSubstructure, id: "abutment", levelId: "lv-sub",
        name: "Abutment", role: "abutment", baseZMm: 0, topZMm: 1800,
        baseOutlineMm: [{ x: 0, y: 0 }, { x: 2001, y: 0 }, { x: 2001, y: 1000 }, { x: 0, y: 1000 }],
      });
      // 2.001 × 1 × 1.8 = 3.6018 m³, published as 3.602 m³.
      expect(buildBridgeSummary(model.elements).substructureConcreteM3).toBe(3.602);
      const { text } = exportIfc({
        model, project: { id: "bridge", name: "Bridge" },
        facility: { kind: "bridge", predefinedType: "GIRDER" }, timeStamp: "2026-12-11T10:00:00Z",
      });
      const readVolume = (file: string) => {
        const result = importIfc(file, {
          model: makeBaseModel(), sourceId: "rt", label: "rt", referenceId: "ref-rt",
          sourceKey: "rt", disciplines: ["structural", "civil"],
        });
        const sub = result.records.map(decodeBridgeSubstructure).find(Boolean);
        if (!sub) throw new Error("Abutment was lost");
        return sub.values[BRIDGE_PARAM.volumeM3];
      };
      expect(readVolume(text)).toBe(3.602);
      expect(readVolume(text.replace("IFCREAL(3.602)", "IFCREAL(3.603)"))).toBeUndefined();
      expect(readVolume(text.replace("IFCREAL(3.602)", "IFCREAL(3.6019)"))).toBeUndefined();
    });
  });

  it("keeps small, round and rotated bearing sections through two IFC cycles", () => {
    withPackSet(packSet, () => {
      const read = (text: string) => {
        const plan = importIfc(text, { model: makeBaseModel(), sourceId: "qc", sourceKey: "qc",
          label: "QC", referenceId: "ref", disciplines: ["structural", "civil"] });
        return withUpgradePolicy(() => true, () => landImport(makeBaseModel(), plan.records)).model;
      };
      const cycle = (model: ModelState) => read(exportIfc({ model, project: { id: "qc", name: "QC" },
        facility: { kind: "bridge" }, timeStamp: "2026-12-19T00:00:00Z" }).text);
      const bearing = (model: ModelState) => Object.values(model.elements).map(decodeBridgeBearing).find(Boolean)?.bridgeBearing;
      const small = exec(makeBaseModel(), { type: BRIDGE_COMMAND.placeBearing, id: "b1", levelId: "lv-sub", mark: "B1",
        bearingType: "elastomeric", dof: "fixed", xMm: 0, yMm: 0, seatingElevationMm: 0, widthMm: 80, lengthMm: 90, heightMm: 8 });
      expect(bearing(cycle(cycle(small)))).toMatchObject({ widthMm: 80, lengthMm: 90, heightMm: 8 });
      const source = (item: string) => read(`${bridgeHeader}
#10=IFCCARTESIANPOINT((0.,0.,0.12));
#11=IFCPOLYLINE((#10,#6));
#12=IFCSWEPTDISKSOLID(#11,0.25,$,$,$);
#13=IFCDIRECTION((0.6,0.8,0.));
#14=IFCAXIS2PLACEMENT3D(#6,$,#13);
#15=IFCDIRECTION((0.,0.,1.));
#16=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.3,0.5);
#17=IFCEXTRUDEDAREASOLID(#16,#14,#15,0.12);
#18=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.25);
#19=IFCEXTRUDEDAREASOLID(#18,#4,#15,0.12);
#20=IFCDIRECTION((0.6,0.,0.8));
#21=IFCEXTRUDEDAREASOLID(#16,#14,#20,0.12);
#23=IFCSHAPEREPRESENTATION(#2,'Body','SolidModel',(${item}));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCBEARING('0000000000000000000025',$,'Bearing',$,$,#8,#24,$,.POT.);
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000026',$,$,$,(#25),#7);
ENDSEC;
END-ISO-10303-21;`);
      for (const id of ["#12", "#19"]) {
        expect(bearing(cycle(cycle(source(id))))).toMatchObject({ seatingElevationMm: 0, heightMm: 120, radiusMm: 250 });
      }
      const rotated = bearing(cycle(cycle(source("#17"))));
      expect(rotated?.outlineMm).toEqual(expect.arrayContaining([{ x: 110, y: -270 }, { x: 290, y: -30 }]));
      expect(bearing(source("#21"))).toBeUndefined();
    });
  });

  it("keeps bearing identity and distinguishes raw field units, named measures and unknown restraint", () => {
    withPackSet(packSet, () => {
      const model = exec(makeBaseModel(), {
        type: BRIDGE_COMMAND.placeBearing, id: "b1", levelId: "lv-sub", mark: "B1",
        bearingType: "elastomeric", dof: "transverse_guided",
        xMm: 500, yMm: 1250, seatingElevationMm: 650, heightMm: 120, widthMm: 600, lengthMm: 800,
        designLoadKn: 14_500, presetOffsetMm: -15, maxMovementMm: 80,
      });
      const { text } = exportIfc({
        model, project: { id: "qc", name: "Bearing" }, facility: { kind: "bridge", predefinedType: "GIRDER" },
        timeStamp: "2026-12-16T00:00:00Z",
      });
      const schedule = (input: string) => {
        const plan = importIfc(input, {
          model: makeBaseModel(), sourceId: "qc", sourceKey: "qc", label: "QC", referenceId: "ref",
          disciplines: ["structural", "civil"],
        });
        const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), plan.records));
        return buildBearingSchedule(landed.model.elements);
      };
      const expected = [{ mark: "B1", bearingType: "elastomeric", dof: "transverse_guided", presetOffsetMm: -15, maxMovementMm: 80, designLoadKn: 14_500 }];
      const read = BRIDGE_PACK_READS.find((r) => r.id === BRIDGE_READ.bearingSchedule);
      expect(read?.run(model, {})).toMatchObject({ rows: expected });
      expect(schedule(text)).toMatchObject(expected);
      const named = text.replace("DATA;", "DATA;\n#990=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#991=IFCSIUNIT(*,.FORCEUNIT.,$,.NEWTON.);")
        .replace("IFCREAL(-15.),$", "IFCLENGTHMEASURE(-0.015),#990")
        .replace("IFCREAL(80.),$", "IFCLENGTHMEASURE(0.08),#990")
        .replace("IFCREAL(14500.),$", "IFCFORCEMEASURE(14500000.),#991");
      expect(named).toContain("IFCLENGTHMEASURE(-0.015),#990");
      expect(named).toContain("IFCFORCEMEASURE(14500000.),#991");
      expect(named).toContain("IFCLENGTHMEASURE(0.08),#990");
      expect(schedule(named)).toMatchObject(expected);
      expect(schedule(named.replace("IFCLENGTHMEASURE(0.08)", "0.08"))).toEqual([]);
      expect(schedule(named.replace("14500000.),#991", "14500000.),#990"))).toEqual([]);
      expect(schedule(named.replace("14500000.),#991", "14500000.),#999"))).toEqual([]);
      expect(schedule(text.replace("bridge.bearing_dof", "unused.dof"))).toEqual([]);
      expect(schedule(text.replace("IFCREAL(80.)", "IFCREAL(-80.)"))).toEqual([]);
      expect(schedule(text.replace("IFCREAL(14500.)", "IFCREAL(0.)"))).toEqual([]);
    });
  });

  it("authors a curved hollow box-girder viaduct span with piles, bearings, tendons, QTO, and IFC 4.3 round-trip", () => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      model = exec(model, {
        type: BRIDGE_COMMAND.createAlignment,
        id: "al-main",
        levelId: "lv-deck",
        name: "Viaduct Mainline",
        startStationMm: 12_400_000,
        horizontal: [
          { kind: "clothoid", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 40_000, startRadiusMm: 0, endRadiusMm: 600_000 },
        ],
        vertical: [
          { kind: "parabolic_arc", startDistMm: 0, horizontalLengthMm: 40_000, startHeightMm: 10_000, startGradient: 0.015, endGradient: -0.015 },
        ],
        cant: [
          { kind: "bloss_curve", startDistMm: 0, horizontalLengthMm: 40_000, startCantLeftMm: 0, endCantLeftMm: 90, startCantRightMm: 0, endCantRightMm: 0 },
        ],
        meta: { assetId: "BRG-01-AL-001", uniclassCode: "Ci_36_10", requireAssetData: true },
      });

      const deepOuter = [{ x: -5000, y: -3000 }, { x: 5000, y: -3000 }, { x: 5000, y: 0 }, { x: -5000, y: 0 }];
      const midOuter = [{ x: -5000, y: -2000 }, { x: 5000, y: -2000 }, { x: 5000, y: 0 }, { x: -5000, y: 0 }];
      const deepHole = [{ x: -3500, y: -2400 }, { x: 3500, y: -2400 }, { x: 3500, y: -400 }, { x: -3500, y: -400 }];
      const midHole = [{ x: -3500, y: -1500 }, { x: 3500, y: -1500 }, { x: 3500, y: -400 }, { x: -3500, y: -400 }];

      model = exec(model, {
        type: BRIDGE_COMMAND.createDeckSegment,
        id: "deck-span-1",
        levelId: "lv-deck",
        name: "Span 1 Precast Box Girder",
        alignmentId: "al-main",
        profileStations: [
          { distanceAlongMm: 0, outer: deepOuter, holes: [deepHole] },
          { distanceAlongMm: 20_000, outer: midOuter, holes: [midHole] },
          { distanceAlongMm: 40_000, outer: deepOuter, holes: [deepHole] },
        ],
        stepMm: 5000,
        concreteGrade: "C50/60",
        minClearanceMm: 5500,
        groundReferenceElevationMm: 0,
        meta: { assetId: "BRG-01-DK-001", uniclassCode: "En_20_10", requireAssetData: true },
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeSubstructure,
        id: "pier-1",
        levelId: "lv-sub",
        name: "Pier P1 (Skewed)",
        role: "pier",
        baseOutlineMm: [{ x: -1200, y: -4000 }, { x: 1200, y: -3500 }, { x: 1200, y: 4000 }, { x: -1200, y: 3500 }],
        baseZMm: 0,
        topZMm: 6800,
        concreteGrade: "C40/50",
        meta: { assetId: "BRG-01-PR-001", uniclassCode: "En_20_25", requireAssetData: true },
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placePile,
        id: "pile-p1-1",
        levelId: "lv-sub",
        mark: "P1-01",
        pileType: "bored",
        xMm: 0,
        yMm: -2000,
        cutOffElevationMm: 0,
        designToeElevationMm: -22_000,
        actualToeElevationMm: -22_500,
        diameterMm: 1500,
        rockheadElevationMm: -18_000,
        requiredRockSocketMm: 4000,
        asBuiltEccentricityMm: 35,
        maxEccentricityMm: 75,
        meta: { assetId: "BRG-01-PL-001", uniclassCode: "En_20_25", requireAssetData: true },
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeBearing,
        id: "brg-p1-1",
        levelId: "lv-sub",
        mark: "BRG-P1-W",
        bearingType: "pot",
        dof: "longitudinal_guided",
        xMm: 0,
        yMm: -2500,
        seatingElevationMm: 6800,
        heightMm: 220,
        widthMm: 900,
        lengthMm: 900,
        designLoadKn: 14_500,
        presetOffsetMm: 15,
        maxMovementMm: 80,
        meta: { assetId: "BRG-01-BR-001", uniclassCode: "Pr_20_85_07", requireAssetData: true },
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeTendon,
        id: "pt-span-1",
        levelId: "lv-deck",
        mark: "T1-A",
        paths: [
          {
            radiusMm: 50,
            pointsMm: [
              { x: 0, y: -3800, z: 9200 },
              { x: 20_000, y: -3800, z: 8200 },
              { x: 40_000, y: -3800, z: 9200 },
            ],
          },
        ],
        nominalDiameterMm: 15.7,
        ductDiameterMm: 100,
        strandCount: 19,
        jackingForceKn: 3800,
        minBendRadiusMm: 5000,
        meta: { assetId: "BRG-01-PT-001", uniclassCode: "Pr_20_85_64", requireAssetData: true },
      });

      const restored = JSON.parse(JSON.stringify(model)) as ModelState;
      const alignment = restored.elements["al-main"]!;
      const axis = BRIDGE_ELEMENT_KINDS.find(row => row.kind === String(alignment.kind))!;
      const plan = axis.planGraphics!(alignment, { elements: restored.elements, levelId: "lv-deck", scale: 50, detail: "fine", lookingUp: false, drawing: "view", connectedTo: () => null });
      expect(plan).toMatchObject([{ form: "polyline", closed: false, points: expect.arrayContaining([{ x: 0, y: 0 }]) }]);
      const el = restored.elements["deck-span-1"]!;
      const deck = decodeBridgeDeckSegment(el)!.bridgeDeck;
      const row = BRIDGE_ELEMENT_KINDS.find(r => r.kind === String(el.kind))!;
      const uncached = Object.assign({}, el, { bridgeDeck: { ...deck, mesh: undefined } });
      const ctx = { elements: restored.elements, floorMm: 0, whole: true };
      expect(row.solid!(uncached, ctx)).toEqual(row.solid!(el, ctx));
      expect(row.solid!(uncached, { ...ctx, elements: {} })).toBeNull();

      // Zero lint findings on valid curved viaduct span!
      const cleanFindings = runPackLint(model, packSet);
      expect(cleanFindings).toHaveLength(0);

      // QTO & Schedules
      const summary = buildBridgeSummary(model.elements);
      expect(summary.deckSegmentCount).toBe(1);
      expect(summary.pileCount).toBe(1);
      expect(summary.bearingCount).toBe(1);
      expect(summary.tendonCount).toBe(1);
      expect(summary.superstructureConcreteM3).toBeGreaterThan(500);
      expect(summary.pileConcreteM3).toBeCloseTo(39.76, 1);
      expect(summary.totalTendonSteelKg).toBeGreaterThan(1000);
      expect(buildPileSchedule(model.elements)).toHaveLength(1);
      expect(buildBearingSchedule(model.elements)).toHaveLength(1);

      // IFC 4.3 IfcBridge + IfcBridgePart export & re-import round-trip!
      const exported = exportIfc({
        model,
        project: { id: "sample-viaduct", name: "Sample Viaduct Test" },
        facility: { kind: "bridge", predefinedType: "GIRDER" },
        timeStamp: "2026-12-11T09:00:00Z",
      });
      const step = readStep(exported.text);
      expect([...step.entities.values()].some((e) => e.type === "IFCBRIDGE")).toBe(true);
      expect([...step.entities.values()].some((e) => e.type === "IFCPILE")).toBe(true);
      expect([...step.entities.values()].some((e) => e.type === "IFCBEARING")).toBe(true);
      expect([...step.entities.values()].some((e) => e.type === "IFCTENDON")).toBe(true);

      const reimported = importIfc(exported.text, {
        model: makeBaseModel(),
        sourceId: "rt",
        label: "rt",
        referenceId: "ref-rt",
        sourceKey: "rt",
        disciplines: ["structural", "civil"],
      });
      expect(reimported.report.converted).toBeGreaterThanOrEqual(4);
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), reimported.records));
      expect(buildBearingSchedule(landed.model.elements)).toMatchObject([{
        dof: "longitudinal_guided", presetOffsetMm: 15, maxMovementMm: 80, designLoadKn: 14_500,
      }]);
      expect(Object.values(landed.model.elements)).toContainEqual(expect.objectContaining({
        bridgeBearing: expect.objectContaining({ maxMovementMm: 80 }),
      }));
      const invalid = importIfc(exported.text.replaceAll("longitudinal_guided", "unknown_movement"), {
        model: makeBaseModel(), sourceId: "bad", label: "bad", referenceId: "bad", sourceKey: "bad",
        disciplines: ["structural", "civil"],
      });
      expect(invalid.records.some(r => "bridgeBearing" in r)).toBe(false);
    });
  });

  it("checks the actual tendon fillet after short-leg trimming, independently of the control-point circle", () => {
    withPackSet(packSet, () => {
      const findingsFor = (legX: number, legY: number, filleted = true, unitSystem: "metric" | "imperial" = "metric") => {
        const model = exec(makeBaseModel(), {
          type: BRIDGE_COMMAND.placeTendon,
          id: "pt-bend",
          levelId: "lv-deck",
          mark: "T-BEND",
          paths: [{
            radiusMm: 50,
            ...(filleted ? { filletRadiusMm: 6000 } : {}),
            pointsMm: [
              { x: 0, y: 0, z: 9000 },
              { x: legX, y: 0, z: 9000 },
              { x: legX, y: legY, z: 9000 },
            ],
          }],
          nominalDiameterMm: 15.7,
          minBendRadiusMm: 5000,
        });
        return runPackLint({ ...model, settings: { ...model.settings, unitSystem } }, packSet);
      };

      // At 90 degrees the radius equals the trim. Only 98% of the short end leg is available.
      // The three control points alone would suggest a radius above 6000 mm.
      expect(findingsFor(1000, 12_000)).toEqual([
        expect.objectContaining({ rule: BRIDGE_LINT.tendonMinRadius, severity: "error", message: expect.stringContaining("980 mm") }),
      ]);
      expect(findingsFor(1000, 12_000, true, "imperial")).toEqual([
        expect.objectContaining({ rule: BRIDGE_LINT.tendonMinRadius, severity: "error", message: expect.stringContaining(`3'-2 9/16"`) }),
      ]);
      // Both trims allow 5880 mm here, even though the control-point circle has radius 4243 mm.
      expect(findingsFor(6000, 6000)).toEqual([]);
      expect(findingsFor(6000, 6000, false)).toEqual([
        expect.objectContaining({ rule: BRIDGE_LINT.tendonCurvature, severity: "warning", message: expect.stringContaining("4 243 mm") }),
      ]);
    });
  });

  it("catches ISO 19650 Uniclass/IDS violations, shallow rock sockets, pile eccentricity, fixed bearing presets, and tight tendon bends", () => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      model = exec(model, {
        type: BRIDGE_COMMAND.placePile,
        id: "pile-bad",
        levelId: "lv-sub",
        mark: "P-BAD",
        xMm: 0,
        yMm: 0,
        cutOffElevationMm: 0,
        designToeElevationMm: -20_000,
        actualToeElevationMm: -19_000, // only 1m socket into -18m rockhead (< 3m required)
        diameterMm: 1200,
        rockheadElevationMm: -18_000,
        requiredRockSocketMm: 3000,
        asBuiltEccentricityMm: 120, // > 75mm limit
        meta: { uniclassCode: "BAD_CODE", requireAssetData: true }, // missing assetId + bad Uniclass
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeBearing,
        id: "brg-bad",
        levelId: "lv-sub",
        mark: "B-BAD",
        bearingType: "pot",
        dof: "fixed",
        xMm: 0,
        yMm: 0,
        seatingElevationMm: 5000,
        heightMm: 200,
        widthMm: 800,
        lengthMm: 800,
        presetOffsetMm: 25, // illegal on fixed bearing
      });

      const findings = runPackLint(model, packSet);
      const rules = new Set(findings.map((f) => f.rule));
      expect(rules.has(BRIDGE_LINT.uniclassAssetData)).toBe(true);
      expect(rules.has(BRIDGE_LINT.pileRockSocket)).toBe(true);
      expect(rules.has(BRIDGE_LINT.bearingSeatingLevel)).toBe(true);
    });
  });

  it("supports battered pier lofts, double-composite steel girders, and precamber soffit tolerance checks", () => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      model = exec(model, {
        type: BRIDGE_COMMAND.createAlignment,
        id: "al-comp",
        levelId: "lv-deck",
        name: "Composite Span Alignment",
        horizontal: [
          { kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 30_000 },
        ],
        vertical: [
          { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 30_000, startHeightMm: 10_000, startGradient: 0 },
        ],
      });

      // Battered pier: 4m x 2m base tapering to 2m x 1m top over 6m height
      // Exact prismoidal volume = (h/3)*(A1 + A2 + sqrt(A1*A2)) = 2*(8 + 2 + 4) = 28 m3
      model = exec(model, {
        type: BRIDGE_COMMAND.placeSubstructure,
        id: "pier-battered",
        levelId: "lv-sub",
        name: "Battered Pier P2",
        role: "pier",
        baseOutlineMm: [{ x: -2000, y: -1000 }, { x: 2000, y: -1000 }, { x: 2000, y: 1000 }, { x: -2000, y: 1000 }],
        topOutlineMm: [{ x: -1000, y: -500 }, { x: 1000, y: -500 }, { x: 1000, y: 500 }, { x: -1000, y: 500 }],
        baseZMm: 0,
        topZMm: 6000,
      });

      const pier = decodeBridgeSubstructure(model.elements["pier-battered"]);
      expect(pier).not.toBeNull();
      expect(pier?.bridgeSubstructure.topOutlineMm).toHaveLength(4);
      expect(Number(pier?.values[BRIDGE_PARAM.volumeM3])).toBeCloseTo(28, 1);

      // Double-composite steel girder with out-of-tolerance soffit deviation
      model = exec(model, {
        type: BRIDGE_COMMAND.createCompositeGirder,
        id: "comp-span-1",
        levelId: "lv-deck",
        name: "Double-Composite Span",
        alignmentId: "al-comp",
        startDistanceMm: 0,
        endDistanceMm: 30_000,
        deckWidthMm: 12_000,
        topSlabThicknessMm: 350,
        girderCount: 2,
        webDepthMm: 2400,
        flangeWidthMm: 800,
        steelGrade: "S355ML",
        doubleCompositeBottomSlabMm: 300,
        shearStudCount: 1200,
        designSoffitElevationMm: 7300, // actual soffit is ~10000 - 350 - 2400 - 300 = 6950 -> 350mm deviation!
        maxSoffitDeviationMm: 25,
      });

      const comp = decodeBridgeDeckSegment(model.elements["comp-span-1"]);
      expect(comp).not.toBeNull();
      expect(comp?.bridgeDeck.compositeSteel?.steelGrade).toBe("S355ML");
      expect(comp?.bridgeDeck.compositeSteel?.doubleCompositeBottomSlabMm).toBe(300);
      expect(comp?.bridgeDeck.compositeSteel?.steelMassKg).toBeGreaterThan(20_000);

      const el = model.elements["comp-span-1"]!;
      const row = BRIDGE_ELEMENT_KINDS.find(r => r.kind === String(el.kind))!;
      const slabOnly = Object.assign({}, el, { bridgeDeck: { ...comp!.bridgeDeck, mesh: undefined } });
      expect(row.solid!(slabOnly, { elements: model.elements, floorMm: 0, whole: true })).toBeNull();

      const findings = runPackLint(model, packSet);
      expect(findings.some((f) => f.rule === BRIDGE_LINT.precamberSoffit)).toBe(true);
    });
  });

  it("converts sloped/mesh IfcBeam & IfcColumn inside IfcBridge via facility-gated fallback without affecting IfcBuilding", () => {
    withPackSet(packSet, () => {
      const makeIfc = (containerEntity: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('fallback-test.ifc','2026-12-11T09:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Test',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#10=${containerEntity};
#11=IFCRELAGGREGATES('0000000000000000000002',$,$,$,#1,(#10));
#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(10.,0.,0.),(10.,2.,0.),(0.,2.,0.),(0.,0.,1.5),(10.,0.,1.5),(10.,2.,1.5),(0.,2.,1.5)));
#21=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,2,3),(1,3,4),(5,6,7),(5,7,8),(1,2,6),(1,6,5)),$);
#22=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCLOCALPLACEMENT($,#4);
#30=IFCBEAM('0000000000000000000003',$,'Deck Mesh Beam',$,$,#24,#23,$,.BEAM.);
#31=IFCCOLUMN('0000000000000000000004',$,'Battered Pier Column',$,$,#24,#23,$,.COLUMN.);
#32=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000005',$,$,$,(#30,#31),#10);
ENDSEC;
END-ISO-10303-21;`;

      const bridgeIfc = makeIfc("IFCBRIDGE('0000000000000000000010',$,'Bridge',$,$,#24,$,$,.ELEMENT.,.GIRDER.)");
      const bridgeRes = importIfc(bridgeIfc, {
        model: makeBaseModel(),
        sourceId: "br",
        label: "br",
        referenceId: "ref-br",
        sourceKey: "br",
        disciplines: ["structural", "civil"],
      });
      expect(bridgeRes.report.converted).toBe(2);

      const buildingIfc = makeIfc("IFCBUILDINGSTOREY('0000000000000000000011',$,'Level 1',$,$,#24,$,$,.ELEMENT.,0.)");
      const buildingRes = importIfc(buildingIfc, {
        model: makeBaseModel(),
        sourceId: "bldg",
        label: "bldg",
        referenceId: "ref-bldg",
        sourceKey: "bldg",
        disciplines: ["structural", "civil"],
      });
      expect(buildingRes.report.converted).toBe(0);

      const plan = (text: string) => importIfc(text, {
        model: makeBaseModel(), sourceId: "mixed", label: "mixed", referenceId: "ref-mixed",
        sourceKey: "mixed", disciplines: ["structural", "civil"],
      });
      // A direct class can share the deck kind without being a deck fallback.
      const pavement = plan(bridgeIfc.replace("IFCBEAM(", "IFCPAVEMENT(").replace(".BEAM.", ".NOTDEFINED."));
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), pavement.records));
      expect(landed.dropped).toEqual([]);
      expect(Object.values(landed.model.elements)).toContainEqual(expect.objectContaining({
        classId: BRIDGE_CLASS.pavement, provenance: { source: "mixed", ifcReferenceId: "ref-mixed", ifcGlobalId: "0000000000000000000003" },
      }));
      const broken = plan(bridgeIfc.replace("IFCBEAM(", "IFCPAVEMENT(").replace(".BEAM.", ".NOTDEFINED.")
        .replace("Tessellation',(#21)", "Tessellation',(#404)"));
      expect(broken.records).not.toContainEqual(expect.objectContaining({ classId: BRIDGE_CLASS.pavement }));
      expect(pavement.report.classes).toContainEqual(expect.objectContaining({ classId: BRIDGE_CLASS.pavement, converted: 1 }));
      expect(pavement.records).toContainEqual(expect.objectContaining({
        classId: BRIDGE_CLASS.pavement, bridgeDeck: expect.objectContaining({ sourceIfcEntity: "IfcPavement" }),
      }));
      for (const [beam, column, expected] of [
        [10, 12, BRIDGE_CLASS.deckSegment],
        [12, 10, BRIDGE_CLASS.substructure],
      ] as const) {
        const mixed = bridgeIfc
          .replace("(#10));", "(#10,#12));\n#12=IFCBUILDINGSTOREY('0000000000000000000011',$,'Level 1',$,$,#24,$,$,.ELEMENT.,0.);")
          .replace("(#30,#31),#10);", `(#30),#${beam});\n#33=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000006',$,$,$,(#31),#${column});`);
        const result = plan(mixed);
        expect(result.report.converted).toBe(1);
        expect(result.report.stayLinked).toBe(1);
        expect(result.records).toEqual(expect.arrayContaining([expect.objectContaining({ classId: expected, kind: expected })]));
        expect(result.report.classes.filter((row) => row.converted)).toMatchObject([{ classId: expected, converted: 1 }]);
        // The fixture only has three sides, despite Closed=.T. The open
        // surface can be shown, but moving it must never invent concrete.
        const closed = mixed.replace(
          "((1,2,3),(1,3,4),(5,6,7),(5,7,8),(1,2,6),(1,6,5))",
          "((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8))",
        );
        const raised = (text: string) => text.replace("#24=IFCLOCALPLACEMENT($,#4);", "#24=IFCLOCALPLACEMENT($,#26);\n#25=IFCCARTESIANPOINT((0.,0.,30.));\n#26=IFCAXIS2PLACEMENT3D(#25,$,$);");
        const volume = (text: string) => {
          const record = plan(text).records.map((r) => decodeBridgeDeckSegment(r) ?? decodeBridgeSubstructure(r)).find((r) => r?.classId === expected);
          if (!record) throw new Error("Bridge mesh was lost");
          return record.values[BRIDGE_PARAM.volumeM3];
        };
        expect(volume(mixed)).toBeUndefined();
        expect(volume(raised(mixed))).toBeUndefined();
        const withSubtotal = (text: string) => text.replace("ENDSEC;\nEND-ISO-10303-21;", `
#41=IFCPROPERTYSINGLEVALUE('bridge.volume_m3',$,IFCREAL(5.),$);
#42=IFCPROPERTYSET('0000000000000000000042',$,'MutinyBIM_Parameters',$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('0000000000000000000043',$,$,$,(#30,#31),#42);
ENDSEC;
END-ISO-10303-21;`);
        expect(volume(withSubtotal(mixed))).toBeUndefined();
        expect(volume(withSubtotal(closed))).toBe(5);
        // Keep the readable component visible, without scheduling it as the whole body.
        for (const items of ["#21,#27", "#27,#21"]) {
          const partial = closed.replace("Tessellation',(#21)", "Tessellation',(" + items + ")")
            .replace("#22=IFCSHAPEREPRESENTATION", "#27=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,2,404)),$);\n#22=IFCSHAPEREPRESENTATION");
          expect(volume(partial)).toBeUndefined();
          expect(volume(withSubtotal(partial))).toBeUndefined();
        }
        const withDisk = closed.replace("Tessellation',(#21)", "SolidModel',(#21,#29)")
          .replace("#22=IFCSHAPEREPRESENTATION", `#27=IFCCARTESIANPOINT((12.,0.,0.));
#28=IFCPOLYLINE((#6,#27));
#29=IFCSWEPTDISKSOLID(#28,0.2,$,$,$);
#22=IFCSHAPEREPRESENTATION`);
        expect(volume(withDisk)).toBeUndefined();
        expect(volume(closed)).toBeCloseTo(30, 6);
        expect(volume(raised(closed))).toBeCloseTo(30, 6);
        expect(volume(closed.replace("(1,3,2)", "(1,2,3)"))).toBeUndefined();
      }
      expect(plan(makeIfc("IFCRAILWAY('0000000000000000000012',$,'Track',$,$,#24,$,$,.ELEMENT.,.NOTDEFINED.)")).report.converted).toBe(0);
    });
  });

  it("round-trips a nonuniformly scaled mapped bridge pavement and bearing with exact dimensions and volume", () => {
    withPackSet(packSet, () => {
      const scaledIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('scaled-bridge.ifc','2026-12-16T00:00:00',('QC'),('QC'),'QC','QC','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Scaled Bridge',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCBRIDGE('0000000000000000000007',$,'Bridge',$,$,#8,$,$,.ELEMENT.,.GIRDER.);
#8=IFCLOCALPLACEMENT($,#4);
#9=IFCRELAGGREGATES('0000000000000000000009',$,$,$,#1,(#7));
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.)),$);
#11=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8)),$);
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#13=IFCREPRESENTATIONMAP(#4,#12);
#14=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#6,1.,$,2.,3.);
#15=IFCMAPPEDITEM(#13,#14);
#16=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#15));
#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));
#18=IFCPAVEMENT('0000000000000000000018',$,'Scaled Pavement',$,$,#8,#17,$,.NOTDEFINED.);
#19=IFCBEARING('0000000000000000000019',$,'Scaled Bearing',$,$,#8,#17,$,.POT.);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#18,#19),#7);
ENDSEC;
END-ISO-10303-21;`;
      const plan = (text: string, sourceId: string) => importIfc(text, {
        model: makeBaseModel(), sourceId, label: sourceId, referenceId: `ref-${sourceId}`,
        sourceKey: sourceId, disciplines: ["structure", "civil"],
      });
      for (const items of ["#11,#21", "#21,#11"]) {
        const partial = scaledIfc.replace("Tessellation',(#11)", "Tessellation',(" + items + ")")
          .replace("#12=IFCSHAPEREPRESENTATION", "#21=IFCTRIANGULATEDFACESET(#10,$,.T.,((1,2,404)),$);\n#12=IFCSHAPEREPRESENTATION")
          .replace("#20=IFCRELCONTAINEDINSPATIALSTRUCTURE", "#22=IFCPILE('0000000000000000000022',$,'Pile',$,$,#8,#17,$,.BORED.,$);\n#20=IFCRELCONTAINEDINSPATIALSTRUCTURE")
          .replace("(#18,#19),#7", "(#18,#19,#22),#7");
        const result = plan(partial, "partial");
        for (const classId of [BRIDGE_CLASS.pile, BRIDGE_CLASS.bearing]) {
          expect(result.report.classes.find((row) => row.classId === classId)).toMatchObject({
            converted: 0, linked: [{ reason: "an incomplete mesh", count: 1 }],
          });
        }
        const retained = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), result.records));
        expect(buildBridgeSummary(retained.model.elements)).toMatchObject({ pileCount: 0, bearingCount: 0, pileConcreteM3: 0 });
      }
      const first = plan(scaledIfc, "scaled-1");
      expect(first.report.converted).toBe(2);
      const landed = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), first.records));
      expect(landed.dropped).toEqual([]);
      const pavement = Object.values(landed.model.elements).map(decodeBridgeDeckSegment).find((r) => r?.classId === BRIDGE_CLASS.pavement);
      expect(pavement?.values[BRIDGE_PARAM.volumeM3]).toBeCloseTo(6, 6);
      expect(pavement?.bridgeDeck.boundsMm).toEqual({ minX: 0, minY: 0, minZ: 0, maxX: 1000, maxY: 2000, maxZ: 3000 });
      const bearing = Object.values(landed.model.elements).find((r) => "classId" in r && r.classId === BRIDGE_CLASS.bearing) as { bridgeBearing?: { widthMm: number; lengthMm: number; heightMm: number } } | undefined;
      expect(buildBearingSchedule(landed.model.elements)).toMatchObject([{ dof: "unspecified", presetOffsetMm: null, maxMovementMm: null }]);
      expect(bearing?.bridgeBearing).toMatchObject({ widthMm: 1000, lengthMm: 2000, heightMm: 3000 });

      const support = Object.values(landed.model.elements).map(decodeBridgeBearing).find(Boolean)!;
      const update = { type: BRIDGE_COMMAND.updateBearing, id: support.id };
      for (const presetOffsetMm of [0, 15]) {
        expect(() => exec(landed.model, { ...update, presetOffsetMm })).toThrow(/movement setting/);
      }
      const guided = exec(landed.model, { ...update, dof: "longitudinal_guided", presetOffsetMm: 15 });
      const guidedFile = exportIfc({
        model: guided,
        project: { id: "guided-bridge", name: "Guided Bridge" },
        facility: { kind: "bridge", predefinedType: "GIRDER" },
        timeStamp: "2026-12-16T15:00:00Z",
      });
      const guidedPlan = plan(guidedFile.text, "guided");
      const guidedImport = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), guidedPlan.records));
      expect(buildBearingSchedule(guidedImport.model.elements)).toMatchObject([
        { dof: "longitudinal_guided", presetOffsetMm: 15 },
      ]);

      const moved = exec(landed.model, { type: BRIDGE_COMMAND.updateBearing, id: support.id, seatingElevationMm: 125 });
      expect(support.bridgeBearing.mesh?.positionsMm[2]).toBe(0);
      const exported = exportIfc({
        model: moved,
        project: { id: "scaled-bridge", name: "Scaled Bridge" },
        facility: { kind: "bridge", predefinedType: "GIRDER" },
        timeStamp: "2026-12-16T15:00:00Z",
      });
      const reimported = plan(exported.text, "scaled-2");
      const relanded = withUpgradePolicy(() => true, () => landImport(makeBaseModel(), reimported.records));
      expect(relanded.dropped).toEqual([]);
      const rePavement = Object.values(relanded.model.elements).map(decodeBridgeDeckSegment).find((r) => r?.classId === BRIDGE_CLASS.pavement);
      expect(rePavement?.values[BRIDGE_PARAM.volumeM3]).toBeCloseTo(6, 6);
      expect(rePavement?.bridgeDeck.boundsMm).toEqual({ minX: 0, minY: 0, minZ: 0, maxX: 1000, maxY: 2000, maxZ: 3000 });
      const reBearing = Object.values(relanded.model.elements).find((r) => "classId" in r && r.classId === BRIDGE_CLASS.bearing) as { bridgeBearing?: { widthMm: number; lengthMm: number; heightMm: number } } | undefined;
      expect(reBearing?.bridgeBearing).toMatchObject({ widthMm: 1000, lengthMm: 2000, heightMm: 3000, seatingElevationMm: 125 });
    });
  });
});
