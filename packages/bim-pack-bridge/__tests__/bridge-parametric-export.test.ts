import {
  alignment3dLengthMm,
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  evaluateAlignmentFrame,
  executeCommand,
  type Command,
  type Level,
  type ModelState,
} from "@permitzip/bim-kernel";
import { PackSet, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { BRIDGE_COMMAND, BRIDGE_KIND, BRIDGE_LINT, BRIDGE_PACK, buildBridgeSummary, buildPileSchedule, computePileVolumeM3, computeTendonSteelMassKg, decodeBridgeAlignment, decodeBridgeDeckSegment, decodeBridgePile, decodeBridgeTendon } from "../src";
import { exportIfc, importIfc, readIfcSource, readStep } from "@permitzip/bim-ifc";

function makeBaseModel(): ModelState {
  const lvDeck: Level = { id: asElementId("lv-deck"), kind: "level", version: 1, authoredRev: {}, name: "Bridge Deck", elevationMm: 10_000 };
  return {
    modelId: "bridge-parametric-export-test",
    revision: asRevision(0),
    elements: { [lvDeck.id]: lvDeck },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function exec(model: ModelState, cmd: Record<string, unknown>): ModelState {
  const res = executeCommand(model, cmd as unknown as Command);
  if (!res.ok) throw new Error(`Command failed: ${JSON.stringify(res)}`);
  return res.model;
}

describe("IFC 4.3 parametric alignment, sectioned-solid, and tendon export", () => {
  const packSet = PackSet.create([BRIDGE_PACK]);

  it.each([true, false])("preserves alignment, deck and tendon geometry (cant %s)", (rolled) => {
    withPackSet(packSet, () => {
      let model = makeBaseModel();

      // Deliberately use id "zz-align" after "aa-deck" alphabetically to verify alignment-first ordering.
      model = exec(model, {
        type: BRIDGE_COMMAND.createAlignment,
        id: "zz-align",
        levelId: "lv-deck",
        name: "Curved Viaduct Alignment",
        horizontal: [
          { kind: "clothoid", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 40_000, startRadiusMm: 0, endRadiusMm: 500_000 },
        ],
        vertical: [
          { kind: "parabolic_arc", startDistMm: 0, horizontalLengthMm: 40_000, startHeightMm: 10_000, startGradient: 0.015, endGradient: -0.015 },
        ],
        cant: rolled ? [
          { kind: "bloss_curve", startDistMm: 0, horizontalLengthMm: 40_000, startCantLeftMm: 0, endCantLeftMm: 80, startCantRightMm: 0, endCantRightMm: 0 },
        ] : undefined,
      });

      const outer = [{ x: -5000, y: -2500 }, { x: 5000, y: -2500 }, { x: 5000, y: 0 }, { x: -5000, y: 0 }];
      const hole = [{ x: -3500, y: -2000 }, { x: 3500, y: -2000 }, { x: 3500, y: -400 }, { x: -3500, y: -400 }];

      model = exec(model, {
        type: BRIDGE_COMMAND.createDeckSegment,
        id: "aa-deck",
        levelId: "lv-deck",
        name: "Hollow Box Span 1",
        alignmentId: "zz-align",
        profileStations: [
          { distanceAlongMm: 0, outer, holes: [hole] },
          { distanceAlongMm: 20_000, outer, holes: [hole] },
          { distanceAlongMm: 40_000, outer, holes: [hole] },
        ],
      });

      model = exec(model, {
        type: BRIDGE_COMMAND.placeTendon,
        id: "pt-1",
        levelId: "lv-deck",
        mark: "PT-01",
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
        strandCount: 19,
        steelGrade: "Y1860S7",
        jackingForceKn: 3800,
        minBendRadiusMm: 5000,
      });

      const exported = exportIfc({
        model,
        project: { id: "param-bridge", name: "Parametric Bridge Export" },
        facility: { kind: "bridge", predefinedType: "GIRDER" },
        timeStamp: "2026-12-11T10:00:00Z",
      });

      const step = readStep(exported.text);
      const types = new Set([...step.entities.values()].map((e) => e.type));

      expect(types.has("IFCALIGNMENT")).toBe(true);
      expect(types.has("IFCALIGNMENTHORIZONTAL")).toBe(true);
      expect(types.has("IFCALIGNMENTVERTICAL")).toBe(true);
      expect(types.has("IFCALIGNMENTCANT")).toBe(rolled);
      expect(types.has("IFCALIGNMENTSEGMENT")).toBe(true);
      expect(types.has("IFCCOMPOSITECURVE")).toBe(true);
      expect(types.has("IFCGRADIENTCURVE")).toBe(true);
      expect(types.has("IFCSEGMENTEDREFERENCECURVE")).toBe(rolled);
      expect(types.has("IFCCLOTHOID")).toBe(true);
      expect(types.has("IFCPOLYNOMIALCURVE")).toBe(true);
      expect(types.has("IFCSECTIONEDSOLIDHORIZONTAL")).toBe(!rolled);
      expect(types.has("IFCARBITRARYPROFILEDEFWITHVOIDS")).toBe(!rolled);
      expect(types.has("IFCPOINTBYDISTANCEEXPRESSION")).toBe(!rolled);
      expect(types.has("IFCAXIS2PLACEMENTLINEAR")).toBe(!rolled);
      expect(types.has("IFCTENDON")).toBe(true);

      // Verify IfcTendon own attributes (SteelGrade, NominalDiameter, CrossSectionArea, TensionForce, MinCurvatureRadius)
      const tendonEnt = [...step.entities.values()].find((e) => e.type === "IFCTENDON");
      expect(tendonEnt).toBeDefined();
      expect(tendonEnt!.args[8]).toEqual({ kind: "string", value: "Y1860S7" });
      expect(tendonEnt!.args[10]).toEqual({ kind: "number", value: 15.7 });
      expect(tendonEnt!.args[12]).toEqual({ kind: "number", value: 3_800_000 });
      expect(tendonEnt!.args[16]).toEqual({ kind: "number", value: 5000 });

      expect(exported.text).not.toContain(".FALSE.");
      expect(tendonEnt!.args[11]).toMatchObject({ kind: "number", value: expect.closeTo(0.00367826, 7) });
      const source = readIfcSource(exported.text, { sourceId: "rt", label: "rt", disciplines: ["structural", "civil"] });
      const deckProduct = source.products.find((p) => p.entity === "IfcBeam" && p.predefinedType === "GIRDER_SEGMENT");
      expect(deckProduct).toBeDefined();
      expect(deckProduct!.geometry.meshes && deckProduct!.geometry.meshes.length > 0).toBe(true);

      const imported = importIfc(exported.text, {
        model: makeBaseModel(),
        sourceId: "rt",
        label: "rt",
        referenceId: "ref-rt",
        sourceKey: "rt",
        disciplines: ["structural", "civil"],
      });
      // All 3 authored elements round-trip: bridge.alignment, bridge.deck_segment, and bridge.tendon.
      expect(imported.report.converted).toBeGreaterThanOrEqual(3);
      if (rolled) {
        const bounds = decodeBridgeDeckSegment(model.elements["aa-deck"])!.bridgeDeck.boundsMm!;
        expect(deckProduct!.geometry.bounds!.max.z).toBeCloseTo(bounds.maxZ, 2);
        expect(deckProduct!.geometry.bounds!.min.z).toBeCloseTo(bounds.minZ, 2);
      }
      const steel = imported.records.map(decodeBridgeTendon).find(Boolean)!.bridgeTendon;
      expect(steel.nominalDiameterMm).toBeCloseTo(15.7);
      expect(steel.steelAreaMm2).toBeCloseTo(Math.PI * 15.7 ** 2 * 19 / 4, 3);
      expect(steel.jackingForceKn).toBe(3800);
      expect(computeTendonSteelMassKg(steel)).toBeCloseTo(computeTendonSteelMassKg(decodeBridgeTendon(model.elements["pt-1"])!.bridgeTendon));

      const importedAlignment = imported.records
        .map((el) => decodeBridgeAlignment(el))
        .find((el) => el !== null);
      expect(importedAlignment).toBeDefined();
      expect(importedAlignment!.kind).toBe(BRIDGE_KIND.alignment);
      expect(importedAlignment!.alignmentSpec.horizontal).toHaveLength(1);
      expect(importedAlignment!.alignmentSpec.horizontal[0]!.kind).toBe("clothoid");
      expect(importedAlignment!.alignmentSpec.horizontal[0]!.lengthMm).toBeCloseTo(40_000, 3);
      expect(importedAlignment!.alignmentSpec.vertical).toHaveLength(1);
      expect(importedAlignment!.alignmentSpec.vertical![0]!.kind).toBe("parabolic_arc");
      if (rolled) expect(importedAlignment!.alignmentSpec.cant?.[0]?.kind).toBe("bloss_curve");

      // Evaluated 3D endpoint + cant roll match the original parametric alignment to sub-millimetre precision.
      const origAlignment = decodeBridgeAlignment(model.elements[asElementId("zz-align")])!;
      const origEnd = evaluateAlignmentFrame(origAlignment.alignmentSpec, 40_000, { cantMode: "follow" });
      const rtEnd = evaluateAlignmentFrame(importedAlignment!.alignmentSpec, 40_000, { cantMode: "follow" });
      expect(rtEnd.origin.x).toBeCloseTo(origEnd.origin.x, 2);
      expect(rtEnd.origin.y).toBeCloseTo(origEnd.origin.y, 2);
      expect(rtEnd.origin.z).toBeCloseTo(origEnd.origin.z, 2);
      expect(rtEnd.cantRad).toBeCloseTo(origEnd.cantRad, 5);
    });
  });

  it("imports IFC 4.3 RC4 10-arg cant segments, skips zero-length terminal markers, and normalizes chainage-shifted StartDistAlong", () => {
    withPackSet(packSet, () => {
      const ifc = [
        "ISO-10303-21;",
        "HEADER;",
        "FILE_DESCRIPTION(('ViewDefinition [Alignment-basedView]'),'2;1');",
        "FILE_NAME('rc4-align.ifc','2026-12-11T10:00:00',(''),(''),'','','');",
        "FILE_SCHEMA(('IFC4X3_ADD2'));",
        "ENDSEC;",
        "DATA;",
        "#1=IFCPROJECT('0000000000000000000001',$,'RC4 Align',$,$,$,$,$,#2);",
        "#2=IFCUNITASSIGNMENT((#3,#4));",
        "#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);",
        "#10=IFCSITE('0000000000000000000010',$,'Site',$,$,#11,$,$,.ELEMENT.,$,$,$,$,$);",
        "#11=IFCLOCALPLACEMENT($,#12);",
        "#12=IFCAXIS2PLACEMENT3D(#13,$,$);",
        "#13=IFCCARTESIANPOINT((0.,0.,0.));",
        "#20=IFCALIGNMENT('0000000000000000000020',$,'VOIE DA',$,$,#11,$,$);",
        "#21=IFCALIGNMENTHORIZONTAL('0000000000000000000021',$,'H',$,$,$,$);",
        "#22=IFCALIGNMENTVERTICAL('0000000000000000000022',$,'V',$,$,$,$);",
        "#23=IFCALIGNMENTCANT('0000000000000000000023',$,'C',$,$,$,$,1.5);",
        "#24=IFCRELNESTS('0000000000000000000024',$,$,$,#20,(#21,#22,#23));",
        "#30=IFCCARTESIANPOINT((100.,200.));",
        "#31=IFCALIGNMENTHORIZONTALSEGMENT($,$,#30,0.,0.,0.,200.,$,.LINE.);",
        "#32=IFCALIGNMENTSEGMENT('0000000000000000000032',$,'H1',$,$,$,$,#31);",
        "#33=IFCCARTESIANPOINT((300.,200.));",
        "#34=IFCALIGNMENTHORIZONTALSEGMENT($,$,#33,0.,0.,0.,0.,$,.LINE.);",
        "#35=IFCALIGNMENTSEGMENT('0000000000000000000035',$,'H-END',$,$,$,$,#34);",
        "#36=IFCRELNESTS('0000000000000000000036',$,$,$,#21,(#32,#35));",
        "#40=IFCALIGNMENTVERTICALSEGMENT($,$,2325.,200.,44.,0.01,0.01,$,.CONSTANTGRADIENT.);",
        "#41=IFCALIGNMENTSEGMENT('0000000000000000000041',$,'V1',$,$,$,$,#40);",
        "#42=IFCRELNESTS('0000000000000000000042',$,$,$,#22,(#41));",
        "#50=IFCALIGNMENTCANTSEGMENT($,$,2325.,200.,0.,0.09,0.,0.,$,.LINEARTRANSITION.);",
        "#51=IFCALIGNMENTSEGMENT('0000000000000000000051',$,'C1',$,$,$,$,#50);",
        "#52=IFCRELNESTS('0000000000000000000052',$,$,$,#23,(#51));",
        "ENDSEC;",
        "END-ISO-10303-21;",
      ].join("\n");

      const imported = importIfc(ifc, {
        model: makeBaseModel(),
        sourceId: "rc4",
        label: "rc4",
        referenceId: "ref-rc4",
        sourceKey: "rc4",
        disciplines: ["civil"],
      });
      expect(imported.report.converted).toBe(1);
      expect(imported.report.stayLinked).toBe(0);

      const al = imported.records
        .map((el) => decodeBridgeAlignment(el))
        .find((el) => el !== null);
      expect(al).toBeDefined();
      expect(al!.alignmentSpec.horizontal).toHaveLength(1);
      expect(alignment3dLengthMm(al!.alignmentSpec)).toBeCloseTo(200_000, 2);
      expect(al!.alignmentSpec.startStationMm).toBeCloseTo(2_325_000, 2);
      expect(al!.alignmentSpec.railHeadDistanceMm).toBeCloseTo(1500, 2);
      expect(al!.alignmentSpec.cant![0]!.kind).toBe("linear_transition");

      const mid = evaluateAlignmentFrame(al!.alignmentSpec, 100_000, { cantMode: "follow" });
      expect(mid.origin.x).toBeCloseTo(200_000, 1);
      expect(mid.origin.y).toBeCloseTo(200_000, 1);
      expect(mid.origin.z).toBeCloseTo(45_000, 1);
      expect(mid.stationMm).toBeCloseTo(2_425_000, 1);
      expect(mid.cantRad).toBeCloseTo(Math.asin(45 / 1500), 4);
    });
  });
});

it.each([0, 1200])("uses physical pile ends for a toe offset of %s mm", (dx) => {
  withPackSet(PackSet.create([BRIDGE_PACK]), () => {
    const base = makeBaseModel();
    const pile = { type: BRIDGE_COMMAND.placePile, levelId: "lv-deck", id: "p", mark: "P",
      diameterMm: 1000, xMm: 500, yMm: 400, cutOffElevationMm: 10000, designToeElevationMm: 0, toeOffsetMm: { x: dx, y: 0 } };
    expect(() => exec(base, { ...pile, id: "lv-deck" })).toThrow(/already in use/);
    const model = exec(base, pile);
    expect(() => exec(model, pile)).toThrow(/already in use/);
    const file = exportIfc({ model, project: { id: "pile", name: "Pile" }, facility: { kind: "bridge" }, timeStamp: "2026-12-11T10:00:00Z" });
    const result = importIfc(file.text, { model: base, sourceId: "p", label: "pile", referenceId: "r", sourceKey: "p", disciplines: ["structural", "civil"] });
    const spec = result.records.map(decodeBridgePile).find(Boolean)!.bridgePile;
    expect(spec).toMatchObject({ cutOffElevationMm: 10000, designToeElevationMm: 0, diameterMm: 1000, toeOffsetMm: { x: dx, y: 0 } });
    expect(computePileVolumeM3(spec)).toBeCloseTo(Math.PI / 4 * Math.hypot(10, dx / 1000), 3);
  });
});

it("rejects inverted pile ends and keeps the as-built rake in schedules and IFC", () => {
  withPackSet(PackSet.create([BRIDGE_PACK]), () => {
    const base = makeBaseModel();
    const pile = {
      type: BRIDGE_COMMAND.placePile, levelId: "lv-deck", id: "p", mark: "P",
      diameterMm: 1000, xMm: 500, yMm: 400, cutOffElevationMm: 5000,
      designToeElevationMm: 0, toeOffsetMm: { x: 3000, y: 0 },
    };
    expect(() => exec(base, { ...pile, actualToeElevationMm: 6000 })).toThrow(/above actualToeElevationMm/);
    const model = exec(base, pile);
    const update = { type: BRIDGE_COMMAND.updatePileAsBuilt, id: "p" };
    expect(() => exec(model, { ...update, cutOffElevationMm: 0 })).toThrow(/above designToeElevationMm/);
    expect(() => exec(model, { ...update, actualToeElevationMm: 5000 })).toThrow(/above actualToeElevationMm/);
    const built = exec(model, { ...update, actualToeElevationMm: 1000 });
    expect(() => exec(built, { ...update, cutOffElevationMm: 500 })).toThrow(/above actualToeElevationMm/);

    // 4 m drop and 3 m rake give a 5 m shaft with a 0.5 m radius.
    expect(buildPileSchedule(built.elements)[0]).toMatchObject({ lengthM: 5, volumeM3: 3.927 });
    expect(buildBridgeSummary(built.elements)).toMatchObject({ totalPileLengthM: 5, pileConcreteM3: 3.927 });
    const file = exportIfc({ model: built, project: { id: "pile", name: "Pile" }, facility: { kind: "bridge" }, timeStamp: "2026-12-11T10:00:00Z" });
    const imported = importIfc(file.text, { model: base, sourceId: "p", label: "pile", referenceId: "r", sourceKey: "p", disciplines: ["structural", "civil"] });
    const spec = imported.records.map(decodeBridgePile).find(Boolean)!.bridgePile;
    expect(spec).toMatchObject({ cutOffElevationMm: 5000, designToeElevationMm: 0, actualToeElevationMm: 1000, toeOffsetMm: { x: 3000, y: 0 } });
  });
});

it("exports an authored single strand in project area units", () => {
  withPackSet(PackSet.create([BRIDGE_PACK]), () => {
    const model = exec(makeBaseModel(), {
      type: BRIDGE_COMMAND.placeTendon, id: "single", mark: "T", levelId: "lv-deck", nominalDiameterMm: 16,
      paths: [{ radiusMm: 50, pointsMm: [{ x: 0, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 }] }],
    });
    const file = exportIfc({ model, project: { id: "pt", name: "PT" }, facility: { kind: "bridge" }, timeStamp: "2026-12-11T10:00:00Z" });
    const tendon = readIfcSource(file.text, { sourceId: "pt", label: "PT", disciplines: ["structural"] })
      .products.find((p) => p.entity === "IfcTendon")!;
    expect(tendon.properties.IfcTendon?.CrossSectionArea).toBeCloseTo(64 * Math.PI, 5);
  });
});

it("uses the original arc for the mass and bend check of a complete IFC tendon", () => {
  withPackSet(PackSet.create([BRIDGE_PACK]), () => {
    const file = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('quarter-turn.ifc','2026-12-16T00:00:00',('QC'),('QC'),'QC','QC','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2,#1,#10));
#10=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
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
#25=IFCTENDON('0000000000000000000008',$,'T',$,$,#8,#24,'T','Y1860S7',$,16.,1000.,$,$,$,$,$);
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000009',$,$,$,(#25),#9);
ENDSEC;
END-ISO-10303-21;`;
    const read = (text: string) => importIfc(text, { model: makeBaseModel(), sourceId: "pt", label: "PT", referenceId: "r", sourceKey: "pt", disciplines: ["structural", "civil"] }).records;
    const lint = (records: ReturnType<typeof read>) => {
      const base = makeBaseModel();
      const model = { ...base, elements: { ...base.elements, ...Object.fromEntries(records.map(r => [r.id, r])) } };
      return runPackLint(model, PackSet.create([BRIDGE_PACK]));
    };
    const partial = file.replace("(#22));", "(#22,#27));\n#27=IFCBOUNDINGBOX(#4,1000.,1000.,16.);");
    expect(read(partial).some(decodeBridgeTendon)).toBe(false);
    expect(read(file.replace("#21,8.,$,$,$", "#21,8.,4.,$,$")).some(decodeBridgeTendon)).toBe(false);
    const loose = read(file.replace("#5,1004.", "#5,3000."));
    expect(loose.some(decodeBridgeTendon)).toBe(true);
    expect(lint(loose).some(f => f.rule === BRIDGE_LINT.tendonMinRadius)).toBe(false);
    const records = read(file);
    const tendon = records.map(decodeBridgeTendon).find(Boolean)!.bridgeTendon;
    const findings = lint(records);
    expect(findings.filter(f => f.rule === BRIDGE_LINT.tendonMinRadius)).toHaveLength(1);
    expect(findings.filter(f => f.rule === BRIDGE_LINT.tendonCurvature)).toHaveLength(0);
    expect(tendon.steelAreaMm2).toBeCloseTo(1000, 9);
    expect(computeTendonSteelMassKg(tendon)).toBe(Math.round(1004 * Math.PI / 2 * 1000 * 7.85e-6 * 100) / 100);
  });
});
