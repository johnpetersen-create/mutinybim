/**
 * @jest-environment node
 *
 * LandXML 1.2 <PipeNetworks> & <Alignments> import, export, quantity takeoffs,
 * pack command execution, and round-trip tests (Issues #317 & #44).
 *
 * 100% synthetic multi-network site fixture:
 *   - Storm Drainage (`pipeNetType="storm"`):
 *       CB-1 (inlet, 350, 0) --SD-101 15" RCP 150 ft--> MH-1 (manhole, 200, 0)
 *       CB-2 (inlet, 200, 100) --SD-102 15" RCP 100 ft--> MH-1 (manhole, 200, 0)
 *       MH-1 (manhole, 200, 0) --SD-103 18" RCP 200 ft--> OF-1 (outfall, 0, 0)
 *   - Sanitary Sewer (`pipeNetType="sanitary"`):
 *       CO-1 (cleanout, 240, 200) --SS-201 6" PVC SDR-26 80 ft--> SMH-1 (manhole, 160, 200)
 *       SMH-1 (manhole, 160, 200) --SS-202 8" PVC SDR-26 160 ft--> SMH-2 (manhole, 0, 200)
 *   - Domestic Water (`pipeNetType="water"`):
 *       GV-1 (gate valve, 0, -80) --WM-301 8" DIP 120 ft--> FH-1 (hydrant, 120, -80)
 *   - Alignment (`Centerline Road A`, staStart 10+00):
 *       500 ft tangent east + 90 deg CCW curve (R=300 ft) + PVI/ParaCurve vertical profile.
 */
import { qty, to } from "@permitzip/bim-units";
import {
  asElementId,
  commandSchema,
  DEFAULT_SETTINGS,
  executeCommand,
  planCommit,
  withUpgradePolicy,
  type Component,
  type MepSystem,
  type ModelState,
  type PartInstance,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import { END_INVERT_KEY, START_INVERT_KEY } from "@permitzip/bim-pack/runtime";
import { solveStormNetwork } from "../src/network";
import { IMPORT_LANDXML_SURFACES } from "../src/grading-command";
import { CIVIL_CLASS, CIVIL_PARAM, CIVIL_RCP, CIVIL_STORM_SERVICE } from "../src/ids";
import { MAX_XML_DEPTH, US_SURVEY_FOOT_METRES } from "../src/landxml";
import {
  alignmentToPathPlacement,
  classifyLandXmlStructure,
  exportLandXmlPipeNetworks,
  IMPORT_LANDXML_PIPE_NETWORKS,
  mapLandXmlNetworkType,
  mapLandXmlPipeMaterial,
  parseLandXmlAlignments,
  parseLandXmlPipeNetworks,
} from "../src/landxml-networks";
import { CIVIL_PACK } from "../src/pack";
import { alignmentLength, formatStation, pointAt, profileElevation, stationOf } from "../src/stationing";

const FT_MM = 304.8;
const IN_MM = 25.4;

const TEST_SET = PackSet.create([CIVIL_PACK]);

/** 100% synthetic multi-network LandXML 1.2 document (Storm + Sanitary + Water + Alignment). */
const SYNTHETIC_SITE_LANDXML = `<?xml version="1.0" encoding="UTF-8"?>
<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
  <Units>
    <Imperial linearUnit="foot" areaUnit="squareFoot" volumeUnit="cubicYard" diameterUnit="inch"/>
  </Units>
  <Project name="Synthetic Utility Site"/>
  <Alignments>
    <Alignment name="Centerline Road A" staStart="1000" length="971.238898">
      <CoordGeom>
        <Line length="500">
          <Start>0 0</Start>
          <End>0 500</End>
        </Line>
        <Curve rot="ccw" radius="300" length="471.238898">
          <Start>0 500</Start>
          <Center>300 500</Center>
          <End>300 800</End>
        </Curve>
      </CoordGeom>
      <Profile name="Road A Profile">
        <ProfAlign name="Road A FG">
          <PVI>1000 100</PVI>
          <ParaCurve length="200">1250 105</ParaCurve>
          <PVI>1500 100</PVI>
        </ProfAlign>
      </Profile>
    </Alignment>
  </Alignments>
  <PipeNetworks>
    <PipeNetwork name="Storm Drainage" pipeNetType="storm">
      <Structs>
        <Struct name="CB-1" desc="Catch Basin Type C" elevRim="100.00" elevSump="95.80">
          <Center>0 350</Center>
          <Invert elev="96.00" flowDir="out" refPipe="SD-101"/>
          <CircStruct diameter="48"/>
        </Struct>
        <Struct name="CB-2" desc="Curb Inlet" elevRim="100.50" elevSump="96.30">
          <Center>100 200</Center>
          <Invert elev="96.50" flowDir="out" refPipe="SD-102"/>
          <CircStruct diameter="48"/>
        </Struct>
        <Struct name="MH-1" desc="Storm Manhole" elevRim="99.80" elevSump="94.80">
          <Center>0 200</Center>
          <Invert elev="95.00" flowDir="in" refPipe="SD-101"/>
          <Invert elev="95.20" flowDir="in" refPipe="SD-102"/>
          <Invert elev="94.80" flowDir="out" refPipe="SD-103"/>
          <CircStruct diameter="48"/>
        </Struct>
        <Struct name="OF-1" desc="Concrete Headwall Outfall" elevRim="97.00" elevSump="93.80">
          <Center>0 0</Center>
          <Invert elev="93.80" flowDir="in" refPipe="SD-103"/>
          <RectStruct width="60" length="48"/>
        </Struct>
      </Structs>
      <Pipes>
        <Pipe name="SD-101" refStart="CB-1" refEnd="MH-1" length="150" slope="0.006667">
          <CircPipe diameter="15" material="RCP" thickness="2.25" manning="0.013"/>
        </Pipe>
        <Pipe name="SD-102" refStart="CB-2" refEnd="MH-1" length="100" slope="0.013">
          <CircPipe diameter="15" material="RCP" thickness="2.25" manning="0.013"/>
        </Pipe>
        <Pipe name="SD-103" refStart="MH-1" refEnd="OF-1" length="200" slope="0.005">
          <CircPipe diameter="18" material="RCP" thickness="2.5" manning="0.013"/>
        </Pipe>
      </Pipes>
    </PipeNetwork>
    <PipeNetwork name="Sanitary Sewer" pipeNetType="sanitary">
      <Structs>
        <Struct name="CO-1" desc="Sanitary Cleanout" elevRim="101.00" elevSump="95.60">
          <Center>200 240</Center>
          <Invert elev="95.60" flowDir="out" refPipe="SS-201"/>
          <CircStruct diameter="12"/>
        </Struct>
        <Struct name="SMH-1" desc="Sanitary Manhole" elevRim="100.20" elevSump="93.90">
          <Center>200 160</Center>
          <Invert elev="94.00" flowDir="in" refPipe="SS-201"/>
          <Invert elev="93.90" flowDir="out" refPipe="SS-202"/>
          <CircStruct diameter="48"/>
        </Struct>
        <Struct name="SMH-2" desc="Sanitary Manhole" elevRim="99.00" elevSump="92.30">
          <Center>200 0</Center>
          <Invert elev="92.30" flowDir="in" refPipe="SS-202"/>
          <CircStruct diameter="48"/>
        </Struct>
      </Structs>
      <Pipes>
        <Pipe name="SS-201" refStart="CO-1" refEnd="SMH-1" length="80" slope="0.02">
          <CircPipe diameter="6" material="PVC SDR-26" manning="0.011"/>
        </Pipe>
        <Pipe name="SS-202" refStart="SMH-1" refEnd="SMH-2" length="160" slope="0.01">
          <CircPipe diameter="8" material="PVC SDR-26" manning="0.011"/>
        </Pipe>
      </Pipes>
    </PipeNetwork>
    <PipeNetwork name="Domestic Water" pipeNetType="water">
      <Structs>
        <Struct name="GV-1" desc="Gate Valve" elevRim="100.00" elevSump="95.00">
          <Center>-80 0</Center>
          <CircStruct diameter="18"/>
        </Struct>
        <Struct name="FH-1" desc="Fire Hydrant Assembly" elevRim="102.50" elevSump="95.00">
          <Center>-80 120</Center>
          <CircStruct diameter="18"/>
        </Struct>
      </Structs>
      <Pipes>
        <Pipe name="WM-301" refStart="GV-1" refEnd="FH-1" length="120">
          <CircPipe diameter="8" material="DIP" hazenWilliams="140"/>
        </Pipe>
      </Pipes>
    </PipeNetwork>
  </PipeNetworks>
</LandXML>`;

describe("LandXML 1.2 PipeNetworks & Alignments parser", () => {
  it("parses multi-network Storm, Sanitary & Water systems with per-pipe inverts and quantity takeoffs", () => {
    const result = parseLandXmlPipeNetworks(SYNTHETIC_SITE_LANDXML);
    expect(result.problems).toEqual([]);
    expect(result.linearUnit).toBe("foot");
    expect(result.diameterUnit).toBe("inch");
    expect(result.networks).toHaveLength(3);

    const storm = result.networks[0]!;
    expect(storm.name).toBe("Storm Drainage");
    expect(storm.networkType).toBe("storm");
    expect(storm.serviceKind).toBe(CIVIL_STORM_SERVICE);
    expect(storm.systemClassId).toBe(CIVIL_CLASS.stormSystem);
    expect(storm.structures).toHaveLength(4);
    expect(storm.pipes).toHaveLength(3);

    // Coordinate order: <Center>northing easting</Center> -> x = easting, y = northing.
    const cb2 = storm.structures.find((s) => s.name === "CB-2")!;
    expect(cb2.classId).toBe(CIVIL_CLASS.stormInlet);
    expect(cb2.xMm).toBeCloseTo(200 * FT_MM, 4);
    expect(cb2.yMm).toBeCloseTo(100 * FT_MM, 4);
    expect(cb2.elevRimMm).toBeCloseTo(100.5 * FT_MM, 4);
    expect(cb2.elevSumpMm).toBeCloseTo(96.3 * FT_MM, 4);
    expect(cb2.invertMm).toBeCloseTo(96.5 * FT_MM, 4);

    // Distinct per-pipe inverts on MH-1 (SD-101 in 95.00, SD-102 in 95.20, SD-103 out 94.80).
    const sd101 = storm.pipes.find((p) => p.name === "SD-101")!;
    const sd102 = storm.pipes.find((p) => p.name === "SD-102")!;
    const sd103 = storm.pipes.find((p) => p.name === "SD-103")!;
    expect(sd101.startInvertMm).toBeCloseTo(96.0 * FT_MM, 4);
    expect(sd101.endInvertMm).toBeCloseTo(95.0 * FT_MM, 4);
    expect(sd102.startInvertMm).toBeCloseTo(96.5 * FT_MM, 4);
    expect(sd102.endInvertMm).toBeCloseTo(95.2 * FT_MM, 4);
    expect(sd103.startInvertMm).toBeCloseTo(94.8 * FT_MM, 4);
    expect(sd103.endInvertMm).toBeCloseTo(93.8 * FT_MM, 4);
    expect(sd101.materialId).toBe(CIVIL_RCP);
    expect(sd101.baseMaterial).toBe("pe");
    expect(sd103.nominalDiameterMm).toBeCloseTo(18 * IN_MM, 4);

    // Rectangular outfall structure shape
    const of1 = storm.structures.find((s) => s.name === "OF-1")!;
    expect(of1.classId).toBe(CIVIL_CLASS.outfall);
    expect(of1.shape).toEqual({ kind: "rectangular", widthMm: 60 * IN_MM, lengthMm: 48 * IN_MM });

    // Sanitary network mappings
    const sanitary = result.networks[1]!;
    expect(sanitary.serviceKind).toBe("civil.sanitary");
    expect(sanitary.systemClassId).toBe("civil.sanitary_system");
    expect(sanitary.structures.find((s) => s.name === "CO-1")?.classId).toBe("civil.sanitary_cleanout");
    expect(sanitary.structures.find((s) => s.name === "SMH-1")?.classId).toBe("civil.sanitary_manhole");
    expect(sanitary.pipes[0]?.materialId).toBe("civil.pvc_sdr26");
    expect(sanitary.pipes[0]?.baseMaterial).toBe("pvc");

    // Water network mappings & sump invert fallback
    const water = result.networks[2]!;
    expect(water.serviceKind).toBe("civil.water");
    expect(water.systemClassId).toBe("civil.water_system");
    expect(water.structures.find((s) => s.name === "GV-1")?.classId).toBe("civil.gate_valve");
    expect(water.structures.find((s) => s.name === "FH-1")?.classId).toBe("civil.fire_hydrant");
    expect(water.structures.find((s) => s.name === "GV-1")?.invertMm).toBeCloseTo(95 * FT_MM, 4);
    const wm301 = water.pipes[0]!;
    expect(wm301.materialId).toBe("civil.dip");
    expect(wm301.baseMaterial).toBe("steel");
    expect(wm301.hazenWilliams).toBe(140);
    expect(wm301.startInvertMm).toBeCloseTo(95.0 * FT_MM, 4);
    expect(wm301.endInvertMm).toBeCloseTo(95.0 * FT_MM, 4);

    // Quantity takeoffs
    const q = result.quantities;
    expect(q.totalStructures).toBe(9);
    expect(q.totalPipes).toBe(6);
    expect(q.totalPipeLengthFt).toBeCloseTo(810, 3);
    expect(q.pipesBySizeAndMaterial).toEqual([
      { networkName: "Domestic Water", networkType: "water", diameterIn: 8, material: "DIP", count: 1, totalLengthFt: 120 },
      { networkName: "Sanitary Sewer", networkType: "sanitary", diameterIn: 6, material: "PVC SDR-26", count: 1, totalLengthFt: 80 },
      { networkName: "Sanitary Sewer", networkType: "sanitary", diameterIn: 8, material: "PVC SDR-26", count: 1, totalLengthFt: 160 },
      { networkName: "Storm Drainage", networkType: "storm", diameterIn: 15, material: "RCP", count: 2, totalLengthFt: 250 },
      { networkName: "Storm Drainage", networkType: "storm", diameterIn: 18, material: "RCP", count: 1, totalLengthFt: 200 },
    ]);
    expect(q.structuresByNetwork.find((r) => r.networkName === "Storm Drainage" && r.classId === CIVIL_CLASS.stormInlet)?.count).toBe(2);
    expect(q.structuresByNetwork.find((r) => r.networkName === "Sanitary Sewer" && r.classId === "civil.sanitary_manhole")?.count).toBe(2);
  });

  it("converts USSurveyFoot (exact 1200/3937 m), international foot, and meter units accurately", () => {
    const usftXml = `<?xml version="1.0"?>
      <LandXML version="1.2">
        <Units><Imperial linearUnit="USSurveyFoot" diameterUnit="inch"/></Units>
        <PipeNetworks>
          <PipeNetwork name="Survey Storm" pipeNetType="storm">
            <Structs>
              <Struct name="S1" elevRim="100"><Center>100000 200000</Center><Invert elev="96" flowDir="out" refPipe="P1"/></Struct>
              <Struct name="S2" elevRim="100"><Center>100000 200100</Center></Struct>
            </Structs>
            <Pipes>
              <Pipe name="P1" refStart="S1" refEnd="S2" length="100" slope="0.01">
                <CircPipe diameter="15" material="HDPE"/>
              </Pipe>
            </Pipes>
          </PipeNetwork>
        </PipeNetworks>
      </LandXML>`;
    const usftRes = parseLandXmlPipeNetworks(usftXml);
    expect(usftRes.problems).toEqual([]);
    expect(usftRes.notes.join(" ")).toMatch(/1200\/3937/);
    const s1 = usftRes.networks[0]!.structures[0]!;
    // Northing -> y, Easting -> x, using exact US survey foot (1200/3937 * 1000 mm)
    expect(s1.xMm).toBeCloseTo(200_000 * US_SURVEY_FOOT_METRES * 1000, 4);
    expect(s1.yMm).toBeCloseTo(100_000 * US_SURVEY_FOOT_METRES * 1000, 4);
    // Distinct from international foot by ~400 mm at 200,000 ft!
    expect(Math.abs(s1.xMm - 200_000 * FT_MM)).toBeGreaterThan(100);
    // End invert derived from start invert - slope * length when end struct has no Invert/elevSump
    const p1 = usftRes.networks[0]!.pipes[0]!;
    expect(p1.startInvertMm).toBeCloseTo(96 * US_SURVEY_FOOT_METRES * 1000, 4);
    expect(p1.endInvertMm).toBeCloseTo(95 * US_SURVEY_FOOT_METRES * 1000, 4);
    expect(p1.materialId).toBe("civil.hdpe");

    const meterXml = `<?xml version="1.0"?>
      <LandXML version="1.2">
        <Units><Metric linearUnit="meter" diameterUnit="millimeter"/></Units>
        <PipeNetworks>
          <PipeNetwork name="Metric Fire" pipeNetType="fire">
            <Structs>
              <Struct name="V1" desc="Gate Valve" elevRim="30.0" elevSump="28.0"><Center>50 10</Center></Struct>
              <Struct name="H1" desc="Hydrant" elevRim="30.5" elevSump="28.0"><Center>50 40</Center></Struct>
            </Structs>
            <Pipes>
              <Pipe name="FM-1" refStart="V1" refEnd="H1" length="30">
                <CircPipe diameter="200" material="PVC C900"/>
              </Pipe>
            </Pipes>
          </PipeNetwork>
        </PipeNetworks>
      </LandXML>`;
    const meterRes = parseLandXmlPipeNetworks(meterXml);
    expect(meterRes.problems).toEqual([]);
    const fm = meterRes.networks[0]!;
    expect(fm.serviceKind).toBe("civil.fire_water");
    expect(fm.systemClassId).toBe("civil.fire_water_system");
    expect(fm.structures[0]!.xMm).toBeCloseTo(10_000, 6);
    expect(fm.structures[0]!.yMm).toBeCloseTo(50_000, 6);
    expect(fm.pipes[0]!.nominalDiameterMm).toBeCloseTo(200, 6);
    expect(fm.pipes[0]!.lengthMm).toBeCloseTo(30_000, 6);
    expect(fm.pipes[0]!.materialId).toBe("civil.pvc_c900");
    expect(fm.pipes[0]!.baseMaterial).toBe("pvc");
  });

  it("parses <Alignments> with Line, Curve, Spiral, PVI & ParaCurve and converts to PathPlacement", () => {
    const parsed = parseLandXmlAlignments(SYNTHETIC_SITE_LANDXML);
    expect(parsed.problems).toEqual([]);
    expect(parsed.alignments).toHaveLength(1);

    const road = parsed.alignments[0]!;
    expect(road.name).toBe("Centerline Road A");
    expect(road.staStartMm).toBeCloseTo(1000 * FT_MM, 4);
    expect(road.coordGeom).toHaveLength(2);
    expect(road.coordGeom[0]?.kind).toBe("line");
    expect(road.coordGeom[1]?.kind).toBe("curve");
    if (road.coordGeom[1]?.kind === "curve") {
      expect(road.coordGeom[1].rot).toBe("ccw");
      expect(road.coordGeom[1].radiusMm).toBeCloseTo(300 * FT_MM, 4);
      expect(road.coordGeom[1].bulge).toBeCloseTo(Math.tan(Math.PI / 8), 6);
    }
    expect(road.profiles).toHaveLength(1);
    expect(road.profiles[0]?.elements).toHaveLength(3);
    expect(road.profiles[0]?.elements[1]?.kind).toBe("para_curve");

    // Convert to PathPlacement and verify stationing.ts math
    const path = alignmentToPathPlacement(road, asElementId("lvl-site"));
    expect(path).not.toBeNull();
    if (!path) throw new Error("expected PathPlacement");
    expect(to(alignmentLength(path), "ft")).toBeCloseTo(500 + 150 * Math.PI, 4);
    const st = stationOf(path, { x: 250 * FT_MM, y: 20 * FT_MM });
    expect(formatStation(st.station)).toBe("12+50.00");
    expect(to(st.offset, "ft")).toBeCloseTo(20, 4);
    const midArc = pointAt(path, qty("length", 1000 + 500 + 75 * Math.PI, "ft"));
    expect(midArc?.directionDeg).toBeCloseTo(45, 4);
    // Parabolic crest at PVI 12+50 (g1 = +2%, g2 = -2%, L = 200 ft -> e = (g2-g1)*L/8 = -1.0 ft -> elev = 104.0 ft)
    expect(to(profileElevation(path, qty("length", 1250, "ft")), "ft")).toBeCloseTo(104.0, 4);

    // Spiral element support
    const spiralXml = `<?xml version="1.0"?>
      <LandXML version="1.2">
        <Units><Imperial linearUnit="foot"/></Units>
        <Alignments>
          <Alignment name="Ramp Spiral" staStart="0">
            <CoordGeom>
              <Spiral length="100" rot="ccw" spiType="clothoid" radiusStart="INF" radiusEnd="300">
                <Start>0 0</Start>
                <PI>0 65</PI>
                <End>15 98</End>
              </Spiral>
            </CoordGeom>
          </Alignment>
        </Alignments>
      </LandXML>`;
    const spiralRes = parseLandXmlAlignments(spiralXml);
    expect(spiralRes.problems).toEqual([]);
    expect(spiralRes.alignments[0]?.coordGeom[0]?.kind).toBe("spiral");
    expect(alignmentToPathPlacement(spiralRes.alignments[0]!, asElementId("lvl-site"))?.segments.length).toBeGreaterThan(1);
  });

  it("maps pipe materials, network types, and structure classifications cleanly", () => {
    expect(mapLandXmlPipeMaterial("RCP")).toMatchObject({ materialId: "civil.rcp", baseMaterial: "pe" });
    expect(mapLandXmlPipeMaterial("DIP")).toMatchObject({ materialId: "civil.dip", baseMaterial: "steel" });
    expect(mapLandXmlPipeMaterial("PVC C900")).toMatchObject({ materialId: "civil.pvc_c900", baseMaterial: "pvc" });
    expect(mapLandXmlPipeMaterial("PVC SDR-26")).toMatchObject({ materialId: "civil.pvc_sdr26", baseMaterial: "pvc" });
    expect(mapLandXmlPipeMaterial("PVC SDR-35")).toMatchObject({ materialId: "civil.pvc_sdr35", baseMaterial: "pvc" });
    expect(mapLandXmlPipeMaterial("PVC", "water")).toMatchObject({ materialId: "civil.pvc_c900", baseMaterial: "pvc" });
    expect(mapLandXmlPipeMaterial("HDPE")).toMatchObject({ materialId: "civil.hdpe", baseMaterial: "pe" });
    expect(mapLandXmlPipeMaterial("PEX")).toMatchObject({ materialId: "civil.pex_a", baseMaterial: "pex" });

    expect(mapLandXmlNetworkType("storm")).toEqual({ networkType: "storm", serviceKind: "civil.storm", systemClassId: "civil.storm_system" });
    expect(mapLandXmlNetworkType("sanitary")).toEqual({ networkType: "sanitary", serviceKind: "civil.sanitary", systemClassId: "civil.sanitary_system" });
    expect(mapLandXmlNetworkType("water")).toEqual({ networkType: "water", serviceKind: "civil.water", systemClassId: "civil.water_system" });
    expect(mapLandXmlNetworkType("fire_water")).toEqual({ networkType: "fire_water", serviceKind: "civil.fire_water", systemClassId: "civil.fire_water_system" });

    expect(classifyLandXmlStructure("IN-1", "Grate Inlet", "storm")).toBe("civil.storm_inlet");
    expect(classifyLandXmlStructure("HW-1", "Headwall", "storm")).toBe("civil.outfall");
    expect(classifyLandXmlStructure("FH-1", "Hydrant", "water")).toBe("civil.fire_hydrant");
    expect(classifyLandXmlStructure("GV-1", "Gate Valve", "water")).toBe("civil.gate_valve");
    expect(classifyLandXmlStructure("CO-1", "Cleanout", "sanitary")).toBe("civil.sanitary_cleanout");
    expect(classifyLandXmlStructure("MH-1", "Manhole", "sanitary")).toBe("civil.sanitary_manhole");
    expect(classifyLandXmlStructure("MH-1", "Manhole", "storm")).toBe("civil.manhole");
  });

  it("refuses DOCTYPE, excessive nesting, malformed XML, and broken refStart/refEnd references", () => {
    const doctype = `<?xml version="1.0"?><!DOCTYPE LandXML SYSTEM "evil.dtd"><LandXML version="1.2"><Units><Imperial linearUnit="foot"/></Units><PipeNetworks/></LandXML>`;
    expect(parseLandXmlPipeNetworks(doctype).problems.join(" ")).toMatch(/document type declaration/i);

    const tooDeep = "<a>".repeat(MAX_XML_DEPTH + 2) + "</a>".repeat(MAX_XML_DEPTH + 2);
    expect(parseLandXmlPipeNetworks(tooDeep).problems.join(" ")).toMatch(/nested more than/);

    expect(parseLandXmlPipeNetworks("not xml at all").problems.join(" ")).toMatch(/isn't a LandXML/);
    expect(parseLandXmlPipeNetworks("<LandXML version='1.2'><Units><Imperial linearUnit='foot'/></Units>").problems.join(" ")).toMatch(/never closes/);

    const brokenRef = `<?xml version="1.0"?>
      <LandXML version="1.2">
        <Units><Imperial linearUnit="foot" diameterUnit="inch"/></Units>
        <PipeNetworks>
          <PipeNetwork name="Broken" pipeNetType="storm">
            <Structs>
              <Struct name="MH-1"><Center>0 0</Center></Struct>
            </Structs>
            <Pipes>
              <Pipe name="P-1" refStart="MH-1" refEnd="MISSING-99" length="100">
                <CircPipe diameter="15" material="RCP"/>
              </Pipe>
            </Pipes>
          </PipeNetwork>
        </PipeNetworks>
      </LandXML>`;
    const broken = parseLandXmlPipeNetworks(brokenRef);
    expect(broken.problems.join(" ")).toMatch(/MISSING-99/);
  });
});

describe("IMPORT_LANDXML_PIPE_NETWORKS_COMMAND & round-trip export", () => {
  const modelId = "c5v-landxml-pipe-networks";

  function commit(head: ModelState, command: unknown): { readonly model: ModelState; readonly summary: readonly string[] } {
    const parsed = withPackSet(TEST_SET, () => commandSchema.safeParse(command));
    if (!parsed.success) {
      throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    const exec = withUpgradePolicy(() => true, () =>
      withPackSet(TEST_SET, () => executeCommand(head, parsed.data)),
    );
    if (!exec.ok) throw new Error(exec.error.message);
    const decided = withUpgradePolicy(() => true, () =>
      withPackSet(TEST_SET, () =>
        planCommit(
          head,
          [],
          {
            idempotencyKey: `c5v-net-${head.revision}`,
            baseRevision: head.revision,
            actor: { id: "agent:test", name: "Test", kind: "agent" },
            command: parsed.data,
          },
          () => "2026-01-15T00:00:00.000Z",
        ),
      ),
    );
    if (!decided.ok) throw new Error(decided.error.message);
    return { model: decided.model, summary: exec.summary ?? [] };
  }

  beforeAll(() => {
    bindModelPacks(modelId, TEST_SET);
  });

  function empty(): ModelState {
    return { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  }

  const storm = {
    type: "civil.layout_storm",
    name: "Station 0",
    structures: [
      { name: "CB1", kind: "catchBasin", x: -12000, y: 5000, width: 1200, rim: 1800, sump: 500, orificeDiameter: 150 },
      { name: "MH0", kind: "manhole", x: 0, y: 0, width: 1500, rim: 1800 },
      { name: "OF1", kind: "outfall", x: 8000, y: 0, width: 1200, rim: 1600 },
    ],
    pipes: [
      { name: "P1", from: "CB1", to: "MH0", diameter: 300, startInvert: 1000, endInvert: 935 },
      { name: "P2", from: "MH0", to: "OF1", diameter: 400, startInvert: 900, endInvert: 860 },
    ],
  };

  it("holds the surveyed bearing and two MH0 port inverts through physical, gravity and LandXML reads", () => {
    const { model } = commit(empty(), storm);
    const runs = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({ start: { x: -12000, y: 5000, z: 1150 }, end: { x: 0, y: 0, z: 1085 } });
    expect(runs[1]).toMatchObject({ start: { x: 0, y: 0, z: 1100 }, end: { x: 8000, y: 0, z: 1060 } });
    const mh = model.elements["st-station-0-mh0"] as PartInstance;
    expect(mh.offsetMm).toBe(900);
    expect(model.elements[mh.typeId]).toMatchObject({ definition: { connectors: [
      { position: [0, 0, 185], diameter: 300, flowDirection: "in" },
      { position: [0, 0, 200], diameter: 400, flowDirection: "out" },
    ] } });
    const result = withPackSet(TEST_SET, () => solveStormNetwork(model.elements));
    expect(result.pipes).toHaveLength(2);
    for (const pipe of result.pipes) expect(pipe.gravity?.slope).toBeCloseTo(0.005, 8);
    const exported = exportLandXmlPipeNetworks(model.elements, { linearUnit: "meter" });
    const back = commit(empty(), { type: IMPORT_LANDXML_PIPE_NETWORKS, landXml: exported.xml });
    // The basin floor sits 500 mm below its outlet. Keep both elevations on exchange.
    expect(back.model.elements["st-station-0-cb1"]).toMatchObject({
      offsetMm: 500,
      values: { "civil.sump_elevation_mm": 500, [CIVIL_PARAM.invertElevation]: 1000 },
    });
    // With no separate sump the lowest port remains the default bottom.
    expect(back.model.elements["st-station-0-mh0"]).toMatchObject({
      offsetMm: 900,
      values: { "civil.sump_elevation_mm": 900, [CIVIL_PARAM.invertElevation]: 900 },
    });
    const read = Object.values(back.model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    expect(read).toHaveLength(2);
    for (const run of runs) expect(read).toContainEqual(expect.objectContaining({ start: run.start, end: run.end }));
  });

  it("sizes the sump, outlet plate, three-port tee and rectangular chamber independently", () => {
    const [a, b, d] = storm.structures;
    const { model } = commit(empty(), {
      ...storm,
      structures: [a, { ...b, kind: "tee" }, d, { name: "Store", kind: "chamber", x: 0, y: 12000,
        width: 2000, length: 5000, rim: 2200, sump: 700 }],
      pipes: [...storm.pipes, { name: "P3", from: "Store", to: "MH0", diameter: 300, startInvert: 1100, endInvert: 970 }],
    });
    const chamber = model.elements["st-station-0-store"] as PartInstance;
    expect(chamber.values["civil.storage_m3"]).toBe(15);
    expect(chamber.offsetMm).toBe(700);
    // A rectangular chamber must not turn into a default round manhole on exchange.
    const xml = exportLandXmlPipeNetworks(model.elements, { linearUnit: "meter" }).xml;
    const { model: restored } = commit(empty(), { type: IMPORT_LANDXML_PIPE_NETWORKS, landXml: xml });
    const back = restored.elements[chamber.id];
    if (back?.kind !== "part") throw new Error("Missing storage chamber");
    expect(restored.elements[back.typeId]).toMatchObject({
      definition: { geometry: [{ kind: "box", size: [2000, 5000, 1500] }] },
    });
    const basin = model.elements["st-station-0-cb1"] as PartInstance;
    expect(basin.offsetMm).toBe(500);
    expect(basin.values["civil.orifice_diameter_mm"]).toBe(150);
    const type = model.elements[basin.typeId];
    expect(type?.kind === "part_type" && type.definition.geometry.some(p => p.kind === "extrusion")).toBe(true);
    const tee = model.elements["st-station-0-mh0"] as PartInstance;
    expect(Object.keys(tee.links ?? {})).toHaveLength(3);
  });

  it("keeps small explicit structure dimensions in the symbol and physical body", () => {
    const { model } = commit(empty(), {
      ...storm,
      structures: storm.structures.map(s => ({ ...s, width: 250, orificeDiameter: undefined })),
      pipes: storm.pipes.map(p => ({ ...p, diameter: 100 })),
    });
    const basin = model.elements["st-station-0-cb1"];
    if (basin?.kind !== "part") throw new Error("Missing basin");
    expect(model.elements[basin.typeId]).toMatchObject({
      definition: { geometry: [{ kind: "cylinder", radius: 125 }], symbol: [{ kind: "circle", radius: 125 }] },
    });
  });

  it("rejects uphill flow, unknown structures, high sumps and overlarge orifices", () => {
    const [p, q] = storm.pipes;
    const [a, ...tail] = storm.structures;
    expect(() => commit(empty(), { ...storm, pipes: [{ ...p, endInvert: 1001 }, q] })).toThrow(/must fall/);
    expect(() => commit(empty(), { ...storm, pipes: [{ ...p, from: "missing" }, q] })).toThrow(/known structures/);
    expect(() => commit(empty(), { ...storm, structures: [{ ...a, sump: 1001 }, ...tail] })).toThrow(/sump/);
    expect(() => commit(empty(), { ...storm, structures: [{ ...a, orificeDiameter: 310 }, ...tail] })).toThrow(/orifice/);
  });

  it("executes IMPORT_LANDXML_PIPE_NETWORKS_COMMAND to create systems, structures, pipes, links, inverts & alignments", () => {
    const { model, summary } = commit(empty(), {
      type: IMPORT_LANDXML_PIPE_NETWORKS,
      landXml: SYNTHETIC_SITE_LANDXML,
      includeAlignments: true,
    });

    const systems = Object.values(model.elements).filter((e): e is MepSystem => e.kind === "mep_system");
    const parts = Object.values(model.elements).filter((e): e is PartInstance => e.kind === "part");
    const segments = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
    const alignments = Object.values(model.elements).filter(
      (e): e is Component => e.kind === "component" && e.classId === CIVIL_CLASS.alignment,
    );

    expect(systems).toHaveLength(3);
    expect(parts).toHaveLength(9);
    expect(segments).toHaveLength(6);
    expect(alignments).toHaveLength(1);

    // Verify exact systemKinds and system classes
    expect(systems.find((s) => s.name === "Storm Drainage")).toMatchObject({
      systemKind: "civil.storm",
      classId: "civil.storm_system",
      domain: "pipe",
    });
    expect(systems.find((s) => s.name === "Sanitary Sewer")).toMatchObject({
      systemKind: "civil.sanitary",
      classId: "civil.sanitary_system",
      domain: "pipe",
    });
    expect(systems.find((s) => s.name === "Domestic Water")).toMatchObject({
      systemKind: "civil.water",
      classId: "civil.water_system",
      domain: "pipe",
    });

    // Verify structure parts carry classId, mark, rim/invert values, position, and mutual links
    const mh1 = parts.find((p) => p.mark === "MH-1")!;
    expect(mh1.classId).toBe(CIVIL_CLASS.manhole);
    expect(mh1.position.x).toBeCloseTo(200 * FT_MM, 2);
    expect(mh1.position.y).toBeCloseTo(0, 2);
    expect(mh1.values[CIVIL_PARAM.rimElevation]).toBeCloseTo(99.8 * FT_MM, 2);
    expect(mh1.values[CIVIL_PARAM.invertElevation]).toBeCloseTo(94.8 * FT_MM, 2);
    expect(Object.keys(mh1.links ?? {})).toHaveLength(3);

    // Verify run_segment pipe size, materialId, per-pipe invert keys, and bidirectional links
    const sd102 = segments.find((s) => s.values?.["civil.pipe_name"] === "SD-102")!;
    expect(sd102.domain).toBe("pipe");
    expect(sd102.size).toMatchObject({
      shape: "pipe",
      nominalMm: 381,
      material: "pe",
      materialId: CIVIL_RCP,
    });
    expect(sd102.values?.[START_INVERT_KEY]).toBeCloseTo(96.5 * FT_MM, 2);
    expect(sd102.values?.[END_INVERT_KEY]).toBeCloseTo(95.2 * FT_MM, 2);
    expect(sd102.links.start).toBeDefined();
    expect(sd102.links.end?.elementId).toBe(mh1.id);

    const ss201 = segments.find((s) => s.values?.["civil.pipe_name"] === "SS-201")!;
    expect(ss201.size).toMatchObject({
      shape: "pipe",
      nominalMm: 152.4,
      material: "pvc",
      materialId: "civil.pvc_sdr26",
    });

    const wm301 = segments.find((s) => s.values?.["civil.pipe_name"] === "WM-301")!;
    expect(wm301.size).toMatchObject({
      shape: "pipe",
      nominalMm: 203.2,
      material: "steel",
      materialId: "civil.dip",
    });

    // Summary includes network names & pipe linear feet by size & material
    const summaryText = summary.join(" ");
    expect(summaryText).toMatch(/Storm Drainage/);
    expect(summaryText).toMatch(/15" RCP/);
    expect(summaryText).toMatch(/250\.0 LF/);
    expect(summaryText).toMatch(/8" DIP/);
  });

  it("handles off-45-degree surveyed LandXML pipes cleanly without kernel geometry refusal and round-trips them", () => {
    const diagXml = `<?xml version="1.0"?>
      <LandXML version="1.2">
        <Units><Imperial linearUnit="foot" diameterUnit="inch"/></Units>
        <PipeNetworks>
          <PipeNetwork name="Diagonal Storm" pipeNetType="storm">
            <Structs>
              <Struct name="IN-1" desc="Storm Inlet" elevRim="102" elevSump="98">
                <Center>0 0</Center>
                <Invert elev="98.0" flowDir="out" refPipe="D-1"/>
              </Struct>
              <Struct name="MH-1" desc="Storm Manhole" elevRim="101" elevSump="96.5">
                <Center>40 120</Center>
                <Invert elev="96.5" flowDir="in" refPipe="D-1"/>
              </Struct>
            </Structs>
            <Pipes>
              <Pipe name="D-1" refStart="IN-1" refEnd="MH-1" length="126.4911">
                <CircPipe diameter="18" material="RCP"/>
              </Pipe>
            </Pipes>
          </PipeNetwork>
        </PipeNetworks>
      </LandXML>`;
    const { model } = commit(empty(), { type: IMPORT_LANDXML_PIPE_NETWORKS, landXml: diagXml });
    const exported = exportLandXmlPipeNetworks(model.elements, { linearUnit: "foot" });
    expect(exported.pipeCount).toBe(1);
    expect(exported.structureCount).toBe(2);
    const reimported = parseLandXmlPipeNetworks(exported.xml);
    expect(reimported.problems).toEqual([]);
    expect(reimported.networks[0]!.pipes).toHaveLength(1);
    expect(reimported.networks[0]!.pipes[0]!.startInvertMm).toBeCloseTo(98 * FT_MM, 1);
    expect(reimported.networks[0]!.pipes[0]!.endInvertMm).toBeCloseTo(96.5 * FT_MM, 1);
  });

  it("round-trips exportLandXmlPipeNetworks -> parseLandXmlPipeNetworks preserving networks, coords, diameters, inverts, surfaces & alignments", () => {
    // Seed a grading surface + all 3 utility networks + alignment in one model
    const surfaceXml = `<?xml version="1.0"?>
      <LandXML version="1.2">
        <Units><Imperial linearUnit="foot"/></Units>
        <Surfaces>
          <Surface name="Proposed"><Definition surfType="TIN">
            <Pnts><P id="1">0 0 100</P><P id="2">0 100 100</P><P id="3">100 100 101</P></Pnts>
            <Faces><F>1 2 3</F></Faces>
          </Definition></Surface>
        </Surfaces>
      </LandXML>`;
    let head = empty();
    head = commit(head, { type: IMPORT_LANDXML_SURFACES, landXml: surfaceXml }).model;
    head = commit(head, {
      type: IMPORT_LANDXML_PIPE_NETWORKS,
      landXml: SYNTHETIC_SITE_LANDXML,
      includeAlignments: true,
    }).model;

    const exported = exportLandXmlPipeNetworks(head.elements, {
      linearUnit: "foot",
      includeSurfaces: true,
      includeAlignments: true,
      projectName: "Roundtrip Site",
    });
    expect(exported.networkCount).toBe(3);
    expect(exported.structureCount).toBe(9);
    expect(exported.pipeCount).toBe(6);
    expect(exported.surfaceCount).toBe(1);
    expect(exported.alignmentCount).toBe(1);

    // Re-parse exported LandXML pipe networks
    const reimported = parseLandXmlPipeNetworks(exported.xml);
    expect(reimported.problems).toEqual([]);
    expect(reimported.networks.map((n) => n.name).sort()).toEqual([
      "Domestic Water",
      "Sanitary Sewer",
      "Storm Drainage",
    ]);
    expect(reimported.quantities.totalStructures).toBe(9);
    expect(reimported.quantities.totalPipes).toBe(6);
    expect(reimported.quantities.totalPipeLengthFt).toBeCloseTo(810, 1);

    const storm = reimported.networks.find((n) => n.name === "Storm Drainage")!;
    expect(storm.structures.map((s) => s.name).sort()).toEqual(["CB-1", "CB-2", "MH-1", "OF-1"]);
    const cb2 = storm.structures.find((s) => s.name === "CB-2")!;
    expect(cb2.xMm).toBeCloseTo(200 * FT_MM, 1);
    expect(cb2.yMm).toBeCloseTo(100 * FT_MM, 1);
    expect(cb2.classId).toBe(CIVIL_CLASS.stormInlet);

    const sd102 = storm.pipes.find((p) => p.name === "SD-102")!;
    expect(sd102.nominalDiameterMm).toBeCloseTo(15 * IN_MM, 1);
    expect(sd102.materialId).toBe(CIVIL_RCP);
    expect(sd102.startInvertMm).toBeCloseTo(96.5 * FT_MM, 1);
    expect(sd102.endInvertMm).toBeCloseTo(95.2 * FT_MM, 1);

    const sd103 = storm.pipes.find((p) => p.name === "SD-103")!;
    expect(sd103.nominalDiameterMm).toBeCloseTo(18 * IN_MM, 1);
    expect(sd103.startInvertMm).toBeCloseTo(94.8 * FT_MM, 1);
    expect(sd103.endInvertMm).toBeCloseTo(93.8 * FT_MM, 1);

    // Re-parse exported alignment
    const reAlign = parseLandXmlAlignments(exported.xml);
    expect(reAlign.problems).toEqual([]);
    expect(reAlign.alignments).toHaveLength(1);
    expect(reAlign.alignments[0]!.name).toBe("Centerline Road A");
    expect(reAlign.alignments[0]!.coordGeom).toHaveLength(2);
    expect(reAlign.alignments[0]!.profiles[0]!.elements.length).toBeGreaterThanOrEqual(3);

    // Metric export also re-parses cleanly
    const metricExport = exportLandXmlPipeNetworks(head.elements, { linearUnit: "meter" });
    const reMetric = parseLandXmlPipeNetworks(metricExport.xml);
    expect(reMetric.problems).toEqual([]);
    expect(reMetric.linearUnit).toBe("meter");
    expect(reMetric.quantities.totalPipeLengthFt).toBeCloseTo(810, 1);
  });

  it("refuses malformed XML or broken pipe references cleanly through the pack command without mutating model", () => {
    const head = empty();
    expect(() =>
      commit(head, {
        type: IMPORT_LANDXML_PIPE_NETWORKS,
        landXml: `<!DOCTYPE LandXML><LandXML version="1.2"><Units><Imperial linearUnit="foot"/></Units><PipeNetworks/></LandXML>`,
      }),
    ).toThrow(/document type declaration/i);
    expect(Object.keys(head.elements)).toEqual([]);
  });
});
