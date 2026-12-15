/**
 * @jest-environment node
 *
 * Issue #1066:
 * 1. Dynamic, configurable linked-IFC 2D door swing arcs driven through
 *    `kernel.linked_plan_display` (`synthesizeSymbol` + `symbolConfig`) with
 *    native IFC `FootPrint`/`Plan` curves taking precedence.
 * 2. `ViewProps.showFloorUnderlay` for linked IFC backgrounds on `ceiling_plan`
 *    (RCP) views: `underlayLowMm`, per-row `floorUnderlay` opt-in/opt-out, and
 *    screened underlay rendering in `buildViewScene` / `buildSheetSceneFor`.
 */
import * as WebIFC from "web-ifc";
import {
  DEFAULT_SETTINGS,
  VIEW_FLOOR_UNDERLAY_FEATURE,
  buildSheetSceneFor,
  buildViewScene,
  isUnderlayReferenceLayer,
  linkedPlanDisplayOf,
  linkedPlanDisplayRowProblems,
  linkedPlanPlacement,
  planCommit,
  withUpgradePolicy,
  type Command,
  type CommandRequest,
  type LinkedPlanDisplay,
  type LinkedPlanDisplayRow,
  type LinkedPlanSymbolInput,
  type ModelState,
  type SheetReference,
} from "@permitzip/bim-kernel";
import {
  ARCHITECTURE_LINKED_PLAN_DISPLAY,
  createArchitectureDoorDisplayRow,
  synthesizeLinkedDoorPlanSymbol,
} from "@permitzip/bim-pack-architecture";
import { cutIfcPlan, type PlanCutOptions } from "../../bim-sheets/src/ifc-plan";
import { IDENTITY4 } from "../../bim-sheets/src/plan-geometry";

const FT = 304.8;

interface DoorSpec {
  readonly idTag: string;
  readonly entity?: "IFCDOOR" | "IFCDOORSTANDARDCASE";
  readonly xFt: number;
  readonly yFt: number;
  readonly rotDeg?: number;
  readonly widthFt: number;
  readonly heightFt?: number;
  readonly depthFt?: number;
  readonly operationType?: string;
  readonly userDefinedOperationType?: string;
  readonly typeOperationType?: string;
  /** Optional native 2D FootPrint polyline (local feet) to verify native 2D curve preservation. */
  readonly nativeFootprint?: readonly (readonly [number, number])[];
}

/** Build a valid IFC4 file in FEET with a slab, wall, ceiling, vanity, optional damper, and specified doors. */
function buildLinkedDoorsIfc(
  doors: readonly DoorSpec[],
  opts?: { readonly includeDamper?: boolean; readonly includeVanity?: boolean },
): string {
  const lines: string[] = [];
  let next = 100;
  const add = (body: string): number => {
    const id = next++;
    lines.push(`#${id}=${body};`);
    return id;
  };
  const guid = (n: number) => `${n.toString(36).padStart(4, "0")}Wave7Door1066000000`.slice(0, 22);
  const contained: number[] = [];

  const pt3 = (x: number, y: number, z: number) => add(`IFCCARTESIANPOINT((${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}))`);
  const pt2 = (x: number, y: number) => add(`IFCCARTESIANPOINT((${x.toFixed(4)},${y.toFixed(4)}))`);
  const dir3 = (x: number, y: number, z: number) => add(`IFCDIRECTION((${x.toFixed(6)},${y.toFixed(6)},${z.toFixed(6)}))`);

  const placementAt = (x: number, y: number, z: number, rotDeg = 0): number => {
    const rad = (rotDeg * Math.PI) / 180;
    const rx = Math.cos(rad);
    const ry = Math.sin(rad);
    const axis = add(`IFCAXIS2PLACEMENT3D(#${pt3(x, y, z)},#3,#${dir3(rx, ry, 0)})`);
    return add(`IFCLOCALPLACEMENT(#20,#${axis})`);
  };

  const boxBody = (cx: number, cy: number, dx: number, dy: number, dz: number): number => {
    const p2 = add(`IFCAXIS2PLACEMENT2D(#${pt2(cx, cy)},#6)`);
    const prof = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,#${p2},${dx.toFixed(4)},${dy.toFixed(4)})`);
    const solid = add(`IFCEXTRUDEDAREASOLID(#${prof},#5,#3,${dz.toFixed(4)})`);
    return add(`IFCSHAPEREPRESENTATION(#15,'Body','SweptSolid',(#${solid}))`);
  };

  // Floor slab (-0.5..0 ft) so deriveModelFrame passes and slab exclusion in RCP underlay is tested.
  {
    const body = boxBody(25, 10, 50, 20, 0.5);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${body}))`);
    contained.push(add(`IFCSLAB('${guid(next)}',#9,'Floor Slab',$,$,#${placementAt(0, 0, -0.5)},#${shape},$,.FLOOR.)`));
  }

  // Full-height wall (0..10 ft) at y = -5 ft (away from doors so wall cut lines don't overlap door bounds).
  {
    const body = boxBody(25, 0, 50, 0.5, 10);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${body}))`);
    contained.push(add(`IFCWALL('${guid(next)}',#9,'Back Wall',$,$,#${placementAt(0, -5, 0)},#${shape},$,.STANDARD.)`));
  }

  // Ceiling (9..9.2 ft) for RCP tests.
  {
    const body = boxBody(25, 10, 50, 20, 0.2);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${body}))`);
    contained.push(add(`IFCCOVERING('${guid(next)}',#9,'ACT Ceiling',$,$,#${placementAt(0, 0, 9)},#${shape},$,.CEILING.)`));
  }

  // Optional vanity / furnishing (0..3 ft) below RCP cut plane.
  if (opts?.includeVanity) {
    const body = boxBody(2, 1, 4, 2, 3);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${body}))`);
    contained.push(add(`IFCFURNISHINGELEMENT('${guid(next)}',#9,'Base Vanity',$,$,#${placementAt(40, 12, 0)},#${shape},$)`));
  }

  // Optional second-trade element (IFCDAMPER) for trade-neutral pack extensibility verification.
  if (opts?.includeDamper) {
    const body = boxBody(1, 0, 2, 1, 1);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${body}))`);
    contained.push(add(`IFCDAMPER('${guid(next)}',#9,'Fire Damper 1',$,$,#${placementAt(30, 14, 2)},#${shape},$,.FIREDAMPER.)`));
  }

  // Doors
  for (const d of doors) {
    const w = d.widthFt;
    const h = d.heightFt ?? 7;
    const depth = d.depthFt ?? 0.25;
    const body = boxBody(w / 2, 0, w, depth, h);
    const reps = [body];
    if (d.nativeFootprint && d.nativeFootprint.length >= 2) {
      const pts = d.nativeFootprint.map(([px, py]) => `#${pt2(px, py)}`).join(",");
      const poly = add(`IFCPOLYLINE((${pts}))`);
      const cset = add(`IFCGEOMETRICCURVESET((#${poly}))`);
      reps.push(add(`IFCSHAPEREPRESENTATION(#16,'FootPrint','GeometricCurveSet',(#${cset}))`));
    }
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${reps.map((r) => `#${r}`).join(",")}))`);
    const pl = placementAt(d.xFt, d.yFt, 0, d.rotDeg ?? 0);
    const entity = d.entity ?? "IFCDOOR";
    const opTok = d.operationType ? `.${d.operationType}.` : "$";
    const userOpTok = d.userDefinedOperationType ? `'${d.userDefinedOperationType}'` : "$";
    const doorId = add(
      `${entity}('${guid(next)}',#9,'${d.idTag}',$,$,#${pl},#${shape},$,${h.toFixed(4)},${w.toFixed(4)},.DOOR.,${opTok},${userOpTok})`,
    );
    contained.push(doorId);

    if (d.typeOperationType) {
      const typeId = add(
        `IFCDOORTYPE('${guid(next)}',#9,'${d.idTag}-Type',$,$,$,$,$,$,.DOOR.,.${d.typeOperationType}.,.F.,$)`,
      );
      add(`IFCRELDEFINESBYTYPE('${guid(next)}',#9,$,$,(#${doorId}),#${typeId})`);
    }
  }

  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(next)}',#9,$,$,(${contained.map((c) => `#${c}`).join(",")}),#23)`);

  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
    "FILE_NAME('wave7-doors.ifc','2026-12-14T00:00:00',('Test'),('Test'),'test','none','');",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCPERSON($,'Test',$,$,$,$,$,$);",
    "#27=IFCORGANIZATION($,'Test',$,$,$);",
    "#7=IFCPERSONANDORGANIZATION(#1,#27,$);",
    "#8=IFCAPPLICATION(#27,'1','Synthetic','SYN');",
    "#9=IFCOWNERHISTORY(#7,#8,$,.ADDED.,$,$,$,0);",
    "#2=IFCCARTESIANPOINT((0.,0.,0.));",
    "#3=IFCDIRECTION((0.,0.,1.));",
    "#4=IFCDIRECTION((1.,0.,0.));",
    "#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);",
    "#6=IFCDIRECTION((1.,0.));",
    "#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);",
    "#15=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#14,$,.MODEL_VIEW.,$);",
    "#16=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('FootPrint','Model',*,*,*,*,#14,$,.MODEL_VIEW.,$);",
    "#17=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
    "#18=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);",
    "#19=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#17);",
    "#12=IFCCONVERSIONBASEDUNIT(#18,.LENGTHUNIT.,'FOOT',#19);",
    "#13=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);",
    "#11=IFCUNITASSIGNMENT((#12,#13));",
    "#10=IFCPROJECT('0000000000000000000001',#9,'Wave7 Doors',$,$,$,$,(#14),#11);",
    "#20=IFCLOCALPLACEMENT($,#5);",
    "#21=IFCSITE('0000000000000000000002',#9,'Site',$,$,#20,$,$,.ELEMENT.,$,$,$,$,$);",
    "#22=IFCBUILDING('0000000000000000000003',#9,'Building',$,$,#20,$,$,.ELEMENT.,$,$,$);",
    "#23=IFCBUILDINGSTOREY('0000000000000000000004',#9,'Level 1',$,$,#20,$,$,.ELEMENT.,0.);",
    "#24=IFCRELAGGREGATES('0000000000000000000005',#9,$,$,#10,(#21));",
    "#25=IFCRELAGGREGATES('0000000000000000000006',#9,$,$,#21,(#22));",
    "#26=IFCRELAGGREGATES('0000000000000000000007',#9,$,$,#22,(#23));",
    ...lines,
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
}

function segmentBounds(segs: readonly number[]): { minX: number; maxX: number; minY: number; maxY: number; count: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < segs.length; i += 2) {
    const x = segs[i] ?? 0;
    const y = segs[i + 1] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY, count: segs.length / 4 };
}

function withModel<T>(api: WebIFC.IfcAPI, ifcText: string, fn: (modelId: number, bytes: Uint8Array) => T): T {
  const bytes = new TextEncoder().encode(ifcText);
  const modelId = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false });
  try {
    return fn(modelId, bytes);
  } finally {
    api.CloseModel(modelId);
  }
}

function cutOpts(bytes: Uint8Array, display: LinkedPlanDisplay, extra: Partial<PlanCutOptions> = {}): PlanCutOptions {
  return {
    id: "arch",
    file: "wave7-doors.ifc",
    bytes,
    discipline: "architecture",
    ifcToHostMetres: IDENTITY4,
    storeyName: "Level 1",
    cutAboveLevelMm: 4 * FT,
    display,
    ...extra,
  };
}

let commitSeq = 0;
function commit(head: ModelState, command: Command): ModelState {
  commitSeq += 1;
  const req: CommandRequest = {
    idempotencyKey: `wave7-1066-${commitSeq}`,
    baseRevision: head.revision,
    actor: { id: "a", name: "Agent", kind: "agent" },
    command,
  };
  const d = planCommit(head, [], req, () => "2026-12-14T00:00:00.000Z");
  if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
  return d.model;
}

describe("Issue #1066 — dynamic configurable linked IFC 2D door swings and RCP floor underlay", () => {
  let api: WebIFC.IfcAPI;
  const defaultArchDisplay = linkedPlanDisplayOf(ARCHITECTURE_LINKED_PLAN_DISPLAY);

  beforeAll(async () => {
    api = new WebIFC.IfcAPI();
    await api.Init();
  });

  it("preserves native IFC 2D FootPrint curves first without invoking the dynamic synthesizer", () => {
    const spy = jest.fn(synthesizeLinkedDoorPlanSymbol);
    const display = linkedPlanDisplayOf([
      ...ARCHITECTURE_LINKED_PLAN_DISPLAY.filter((r) => r.id !== "architecture.doors"),
      { ...createArchitectureDoorDisplayRow(), synthesizeSymbol: spy },
    ]);
    // Custom distinctive FootPrint diagonal extending to y = +4.5 ft (larger than a 3 ft swing).
    const ifc = buildLinkedDoorsIfc([
      {
        idTag: "NativeFootprintDoor",
        xFt: 5,
        yFt: 0,
        widthFt: 3,
        operationType: "SINGLE_SWING_LEFT",
        nativeFootprint: [
          [0, 0],
          [0, 4.5],
          [3, 0],
        ],
      },
    ]);

    withModel(api, ifc, (modelId, bytes) => {
      const { plan, stats } = cutIfcPlan(api, modelId, cutOpts(bytes, display));
      expect(spy).not.toHaveBeenCalled();
      expect(stats.symbols).toBeGreaterThanOrEqual(1);
      expect(stats.symbolFallbacks).toBe(0);
      const doorLayer = plan.layers.find((l) => l.category === "IFCDOOR");
      expect(doorLayer).toBeDefined();
      const b = segmentBounds(doorLayer!.segments);
      expect(b.maxY / FT).toBeCloseTo(4.5, 1);
    });
  });

  it("dynamically synthesizes 2D swing arcs and sliding panels for 3D-only IFC doors across OperationTypes, IFCDOORSTANDARDCASE, and type-inherited OperationType", () => {
    const checkOp = (spec: DoorSpec, assertFn: (segs: readonly number[]) => void) => {
      const ifc = buildLinkedDoorsIfc([spec]);
      withModel(api, ifc, (modelId, bytes) => {
        const { plan, stats } = cutIfcPlan(api, modelId, cutOpts(bytes, defaultArchDisplay));
        expect(stats.symbols).toBeGreaterThanOrEqual(1);
        expect(stats.symbolFallbacks).toBe(0);
        const layer = plan.layers.find((l) => l.category === (spec.entity ?? "IFCDOOR"));
        expect(layer).toBeDefined();
        assertFn(layer!.segments);
      });
    };

    // 1. SINGLE_SWING_LEFT (3 ft = 914.4 mm at x = 5 ft): hinge on left jamb, swings into +Y ~2.83 ft.
    checkOp({ idTag: "D-Left", xFt: 5, yFt: 0, widthFt: 3, operationType: "SINGLE_SWING_LEFT" }, (segs) => {
      const b = segmentBounds(segs);
      expect(b.count).toBeGreaterThanOrEqual(12); // jambs + leaf box + tessellated swing arc
      expect(b.maxY).toBeGreaterThan(800);
      expect(b.maxY).toBeLessThan(950);
      // Open leaf segments reaching maxY sit on the left jamb (~5 ft + 45..90 mm), not the right jamb (~8 ft).
      const highXs: number[] = [];
      for (let i = 0; i + 3 < segs.length; i += 4) {
        if ((segs[i + 1] ?? 0) > 750 || (segs[i + 3] ?? 0) > 750) {
          highXs.push(segs[i] ?? 0, segs[i + 2] ?? 0);
        }
      }
      expect(Math.min(...highXs)).toBeLessThan(5 * FT + 150);
    });

    // 2. SINGLE_SWING_RIGHT (3 ft at x = 5 ft): hinge on right jamb (~8 ft), swings into +Y.
    checkOp({ idTag: "D-Right", xFt: 5, yFt: 0, widthFt: 3, operationType: "SINGLE_SWING_RIGHT" }, (segs) => {
      const b = segmentBounds(segs);
      expect(b.count).toBeGreaterThanOrEqual(12);
      expect(b.maxY).toBeGreaterThan(800);
      const highXs: number[] = [];
      for (let i = 0; i + 3 < segs.length; i += 4) {
        if ((segs[i + 1] ?? 0) > 750 || (segs[i + 3] ?? 0) > 750) {
          highXs.push(segs[i] ?? 0, segs[i + 2] ?? 0);
        }
      }
      expect(Math.max(...highXs)).toBeGreaterThan(8 * FT - 150);
    });

    // 3. DOUBLE_DOOR_SINGLE_SWING (6 ft wide): two half-width leaves (~3 ft swing each) reaching +Y at BOTH jambs.
    checkOp({ idTag: "D-Double", xFt: 5, yFt: 0, widthFt: 6, operationType: "DOUBLE_DOOR_SINGLE_SWING" }, (segs) => {
      const b = segmentBounds(segs);
      expect(b.count).toBeGreaterThanOrEqual(20);
      expect(b.maxY).toBeGreaterThan(820);
      expect(b.maxY).toBeLessThan(1000); // half of 6 ft, NOT 6 ft!
      const highXs: number[] = [];
      for (let i = 0; i + 3 < segs.length; i += 4) {
        if ((segs[i + 1] ?? 0) > 800 || (segs[i + 3] ?? 0) > 800) {
          highXs.push(segs[i] ?? 0, segs[i + 2] ?? 0);
        }
      }
      expect(Math.min(...highXs)).toBeLessThan(5.5 * FT);
      expect(Math.max(...highXs)).toBeGreaterThan(10.5 * FT);
    });

    // 4. SLIDING_TO_LEFT (6 ft wide): staggered panels + direction arrow, shallow Y extent (no 3 ft swing arc).
    checkOp({ idTag: "D-Slide", xFt: 5, yFt: 0, widthFt: 6, operationType: "SLIDING_TO_LEFT" }, (segs) => {
      const b = segmentBounds(segs);
      expect(b.count).toBeGreaterThanOrEqual(8);
      expect(b.maxY).toBeGreaterThan(100);
      expect(b.maxY).toBeLessThan(350);
    });

    // 5. Type-inherited OperationType via IFCRELDEFINESBYTYPE on IFCDOORSTANDARDCASE, rotated 90° CCW.
    checkOp(
      {
        idTag: "D-TypeInherited",
        entity: "IFCDOORSTANDARDCASE",
        xFt: 10,
        yFt: 2,
        rotDeg: 90,
        widthFt: 3,
        typeOperationType: "SINGLE_SWING_LEFT",
      },
      (segs) => {
        const b = segmentBounds(segs);
        expect(b.count).toBeGreaterThanOrEqual(12);
        // Rotated 90° CCW: local +Y maps to world -X, so swing reaches ~10 ft - 2.83 ft = ~7.17 ft in X.
        expect(b.minX).toBeLessThan(10 * FT - 800);
        expect(b.maxY).toBeGreaterThan(5 * FT - 100);
      },
    );
  });

  it("supports dynamic pack/firm symbolConfig overrides (swingAngleDeg, leafStyle, custom operationMap, defaultOperation: null) and updates display fingerprint", () => {
    const defaultDisplay = linkedPlanDisplayOf([
      ...ARCHITECTURE_LINKED_PLAN_DISPLAY.filter((r) => r.id !== "architecture.doors"),
      createArchitectureDoorDisplayRow(),
    ]);
    const tight45Display = linkedPlanDisplayOf([
      ...ARCHITECTURE_LINKED_PLAN_DISPLAY.filter((r) => r.id !== "architecture.doors"),
      createArchitectureDoorDisplayRow({
        swingAngleDeg: 45,
        arcSegments: 6,
        leafStyle: "line",
        operationMap: { BARN_SLIDE: "sliding_to_right" },
      }),
    ]);
    const noDefaultDisplay = linkedPlanDisplayOf([
      ...ARCHITECTURE_LINKED_PLAN_DISPLAY.filter((r) => r.id !== "architecture.doors"),
      createArchitectureDoorDisplayRow({ defaultOperation: null }),
    ]);

    expect(linkedPlanDisplayRowProblems(ARCHITECTURE_LINKED_PLAN_DISPLAY)).toEqual([]);
    expect(tight45Display.fingerprint).not.toBe(defaultDisplay.fingerprint);
    expect(noDefaultDisplay.fingerprint).not.toBe(defaultDisplay.fingerprint);

    // 45° swing extends to sin(45°) * clearW (~583 mm + 38 mm = ~621 mm), strictly shallower than 90° (~862 mm).
    const swingIfc = buildLinkedDoorsIfc([{ idTag: "D-Angle", xFt: 5, yFt: 0, widthFt: 3, operationType: "SINGLE_SWING_LEFT" }]);
    withModel(api, swingIfc, (modelId, bytes) => {
      const cut90 = cutIfcPlan(api, modelId, cutOpts(bytes, defaultDisplay));
      const cut45 = cutIfcPlan(api, modelId, cutOpts(bytes, tight45Display));
      const b90 = segmentBounds(cut90.plan.layers.find((l) => l.category === "IFCDOOR")!.segments);
      const b45 = segmentBounds(cut45.plan.layers.find((l) => l.category === "IFCDOOR")!.segments);
      expect(b45.maxY).toBeGreaterThan(580);
      expect(b45.maxY).toBeLessThan(670);
      expect(b45.maxY).toBeLessThan(b90.maxY - 180);
    });

    // Custom USERDEFINED operation mapped via `symbolConfig.operationMap`.
    const customOpIfc = buildLinkedDoorsIfc([
      { idTag: "D-Barn", xFt: 5, yFt: 0, widthFt: 6, operationType: "USERDEFINED", userDefinedOperationType: "BARN_SLIDE" },
    ]);
    withModel(api, customOpIfc, (modelId, bytes) => {
      const cutBarn = cutIfcPlan(api, modelId, cutOpts(bytes, tight45Display));
      const b = segmentBounds(cutBarn.plan.layers.find((l) => l.category === "IFCDOOR")!.segments);
      // Rendered as sliding_to_right (shallow Y < 350 mm), not a 6 ft swing arc.
      expect(b.maxY).toBeGreaterThan(100);
      expect(b.maxY).toBeLessThan(350);
    });

    // `defaultOperation: null` causes a door with omitted OperationType to fall back cleanly to 3D body projection.
    const unspecifiedIfc = buildLinkedDoorsIfc([{ idTag: "D-NoOp", xFt: 5, yFt: 0, widthFt: 3 }]);
    withModel(api, unspecifiedIfc, (modelId, bytes) => {
      const res = cutIfcPlan(api, modelId, cutOpts(bytes, noDefaultDisplay));
      expect(res.stats.symbolFallbacks).toBe(1);
    });
  });

  it("reuses kernel.linked_plan_display dynamically for a second non-architectural pack (IFCDAMPER custom synthesizer + floorUnderlay)", () => {
    const damperSynth = (input: LinkedPlanSymbolInput): readonly number[] => {
      const cx = (input.localBoundsMm.minX + input.localBoundsMm.maxX) / 2;
      const cy = (input.localBoundsMm.minY + input.localBoundsMm.maxY) / 2;
      const diag = typeof input.config?.bladeSpanMm === "number" ? input.config.bladeSpanMm : 300;
      return [cx - diag / 2, cy - diag / 2, cx + diag / 2, cy + diag / 2];
    };
    const damperRow: LinkedPlanDisplayRow = {
      id: "mechanical.test_damper",
      label: "Custom fire damper symbol",
      ifcEntities: ["IFCDAMPER"],
      drawAs: "symbol",
      cut: true,
      below: true,
      above: true,
      ceilingPlan: false,
      floorUnderlay: true,
      symbolConfig: { bladeSpanMm: 500 },
      synthesizeSymbol: damperSynth,
    };
    expect(linkedPlanDisplayRowProblems([damperRow])).toEqual([]);
    const display = linkedPlanDisplayOf([damperRow, ...ARCHITECTURE_LINKED_PLAN_DISPLAY]);

    // Verify `floorUnderlay: true` opts a `ceilingPlan: false` category into RCP floor underlay, and stays off without underlayBelow.
    const rule = display.rules.IFCDAMPER;
    expect(linkedPlanPlacement(rule, 600, 900, { cutMm: 2743, lowMm: 2286, highMm: 3048, lookingUp: true, detail: "medium" })).toBe("skip");
    expect(
      linkedPlanPlacement(rule, 600, 900, { cutMm: 2743, lowMm: 2286, highMm: 3048, lookingUp: true, underlayBelow: true, underlayLowMm: -10, detail: "medium" }),
    ).toBe("below");

    const ifc = buildLinkedDoorsIfc([], { includeDamper: true });
    withModel(api, ifc, (modelId, bytes) => {
      const rcp = cutIfcPlan(api, modelId, cutOpts(bytes, display, { lookingUp: true, underlayBelow: true, cutAboveLevelMm: 9 * FT, lowestAboveLevelMm: 7.5 * FT, topAboveLevelMm: 10 * FT }));
      const damperLayer = rcp.plan.layers.find((l) => l.category === "IFCDAMPER");
      expect(damperLayer).toBeDefined();
      expect(isUnderlayReferenceLayer(damperLayer!)).toBe(true);
      expect(damperLayer!.segments.length).toBe(4); // exact single diagonal blade from damperSynth
    });
  });

  it("cuts and renders linked IFC RCP floor underlay (with synthesized door swings) in screened tone when showFloorUnderlay is true, and hides it when false", () => {
    const ifc = buildLinkedDoorsIfc(
      [{ idTag: "D-Rcp", xFt: 5, yFt: 2, widthFt: 3, operationType: "SINGLE_SWING_LEFT" }],
      { includeVanity: true },
    );

    withModel(api, ifc, (modelId, bytes) => {
      // RCP with viewBottomMm = 7.5 ft (above the 7 ft door and 3 ft vanity!):
      // 1) Without underlayBelow: neither door nor vanity appears; ceiling appears.
      const plainCut = cutIfcPlan(
        api,
        modelId,
        cutOpts(bytes, defaultArchDisplay, {
          lookingUp: true,
          cutAboveLevelMm: 9 * FT,
          lowestAboveLevelMm: 7.5 * FT,
          topAboveLevelMm: 10 * FT,
        }),
      );
      expect(plainCut.plan.layers.some((l) => l.category === "IFCCOVERING")).toBe(true);
      expect(plainCut.plan.layers.some((l) => l.category === "IFCDOOR")).toBe(false);
      expect(plainCut.plan.layers.some((l) => l.category === "IFCFURNISHINGELEMENT")).toBe(false);
      expect(plainCut.plan.layers.some((l) => isUnderlayReferenceLayer(l))).toBe(false);

      // 2) With underlayBelow: true even with lowestAboveLevelMm = 7.5 ft:
      //    door (with synthesized 2D swing arc!) + vanity appear as `:underlay:` layers; floor slab stays excluded; ceiling stays normal projection.
      const underlayCut = cutIfcPlan(
        api,
        modelId,
        cutOpts(bytes, defaultArchDisplay, {
          lookingUp: true,
          underlayBelow: true,
          cutAboveLevelMm: 9 * FT,
          lowestAboveLevelMm: 7.5 * FT,
          topAboveLevelMm: 10 * FT,
        }),
      );
      const doorUnderlay = underlayCut.plan.layers.find((l) => l.category === "IFCDOOR");
      const vanityUnderlay = underlayCut.plan.layers.find((l) => l.category === "IFCFURNISHINGELEMENT");
      const ceilingLayer = underlayCut.plan.layers.find((l) => l.category === "IFCCOVERING");
      expect(doorUnderlay).toBeDefined();
      expect(vanityUnderlay).toBeDefined();
      expect(ceilingLayer).toBeDefined();
      expect(underlayCut.plan.layers.some((l) => l.category === "IFCSLAB")).toBe(false);
      expect(isUnderlayReferenceLayer(doorUnderlay!)).toBe(true);
      expect(isUnderlayReferenceLayer(vanityUnderlay!)).toBe(true);
      expect(isUnderlayReferenceLayer(ceilingLayer!)).toBe(false);
      // Door underlay carries synthesized swing arc segments (not a 4-segment closed box).
      expect(doorUnderlay!.segments.length / 4).toBeGreaterThanOrEqual(12);

      // 3) End-to-end buildViewScene & buildSheetSceneFor rendering tones:
      let m: ModelState = { modelId: "rcp-linked-1066", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
      withUpgradePolicy((f) => f === VIEW_FLOOR_UNDERLAY_FEATURE, () => {
        m = commit(m, {
          type: "create_view",
          viewId: "v-rcp-off",
          name: "RCP Off",
          viewType: "ceiling_plan",
          crop: { min: { x: -5 * FT, y: -10 * FT }, max: { x: 55 * FT, y: 25 * FT } },
          props: { level: "Level 1", scale: 48, cutHeightMm: 9 * FT, viewBottomMm: 7.5 * FT },
        });
        m = commit(m, {
          type: "create_view",
          viewId: "v-rcp-on",
          name: "RCP On",
          viewType: "ceiling_plan",
          crop: { min: { x: -5 * FT, y: -10 * FT }, max: { x: 55 * FT, y: 25 * FT } },
          props: { level: "Level 1", scale: 48, cutHeightMm: 9 * FT, viewBottomMm: 7.5 * FT, showFloorUnderlay: true },
        });
      });
      m = commit(m, { type: "create_sheet", sheetId: "s-rcp", number: "E-203", name: "LIGHTING RCP" });
      m = commit(m, { type: "place_viewport", viewportId: "vp-rcp", sheetId: "s-rcp", viewId: "v-rcp-on", center: { x: 350, y: 250 }, scale: 48 });

      const bg: SheetReference = {
        plan: underlayCut.plan,
        pen: "medium",
        tone: "ink",
        strokes: { cut: { pen: "wide", tone: "ink" }, projection: { pen: "thin", tone: "ink" } },
      };

      // Even if a stale underlay background is passed to an RCP with showFloorUnderlay unset/false, `:underlay:` layers are dropped cleanly.
      const sceneOff = buildViewScene(m, "v-rcp-off", [bg]).scene;
      const offScreened = sceneOff.primitives.filter((p) => p.kind === "line" && p.tone === "screened").length;
      const offHalftone = sceneOff.primitives.filter((p) => p.kind === "line" && p.tone === "halftone").length;
      expect(offScreened).toBe(0);
      expect(offHalftone).toBeGreaterThan(0);

      // When showFloorUnderlay: true, linked `:underlay:` layers render in screened tone while ceiling-level layers stay halftone.
      const sceneOn = buildViewScene(m, "v-rcp-on", [bg]).scene;
      const onScreened = sceneOn.primitives.filter((p) => p.kind === "line" && p.tone === "screened").length;
      const onHalftone = sceneOn.primitives.filter((p) => p.kind === "line" && p.tone === "halftone").length;
      expect(onScreened).toBeGreaterThanOrEqual(12); // door swing + vanity underlay lines
      expect(onHalftone).toBe(offHalftone);

      // Printed sheet scene preserves the exact screened linked underlay too.
      const sheetScene = buildSheetSceneFor(m, "s-rcp", { projectName: "RCP Underlay Test", backgrounds: { "v-rcp-on": [bg] } });
      expect(sheetScene.primitives.filter((p) => p.kind === "line" && p.tone === "screened").length).toBeGreaterThanOrEqual(12);
    });
  });
});
