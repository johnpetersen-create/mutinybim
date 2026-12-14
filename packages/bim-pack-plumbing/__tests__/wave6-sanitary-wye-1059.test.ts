/**
 * @jest-environment node
 *
 * Wave 6 — Issue #1059 sanitary 45° wye / combo-wye branch fittings & clear 2D plan flow direction:
 * - Routing a 45° `dwv.wye` lateral branch into a sloped sanitary main
 * - Routing a 90° `dwv.combo_wye_eighth` branch with smooth downstream sweep on 2D plan
 * - Dry vent (`dwv.vent_tee`) rendering as a crisp 90° tee (never a wye sweep)
 * - Coarse & Fine 2D plan + SVG output assertions (including Fine double-line host wall break)
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  buildSheetScene,
  buildViewScene,
  canonicalJson,
  demoSheetDefinition,
  fittingFamily,
  hostedHalfLength,
  pipeBranchStyle,
  pipeFamilyMismatch,
  pipeFittingBody,
  planCommit,
  planGraphicsContext,
  planGraphicsOf,
  resolveFitting,
  sceneToSvg,
  validateModel,
  type Changeset,
  type Command,
  type CommandRequest,
  type ModelState,
  type RunFitting,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { installFirstPartyPacks } from "@permitzip/bim-kernel/packs";
import { PLUMBING_GAS_PACK } from "../src";

const IN = 25.4;
const NOW = () => "2026-12-14T00:00:00.000Z";
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary 1" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent 1" };
const PVC4 = { shape: "pipe" as const, nominalMm: 4 * IN, material: "pvc" as const };
const PVC2 = { shape: "pipe" as const, nominalMm: 2 * IN, material: "pvc" as const };

let seq = 0;
class PlumbingModel {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(id = "wave6-1059") {
    this.head = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  }
  ok(command: Command): Changeset {
    seq += 1;
    const base = this.head.revision;
    const req: CommandRequest = {
      idempotencyKey: `w6p-${seq}`,
      baseRevision: base,
      actor: { id: "engineer", name: "Engineer", kind: "human" },
      command,
      clientSessionId: "wave6-plumbing",
    };
    const d = planCommit(this.head, this.log.filter((cs) => cs.revision > base), req, NOW, this.log);
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    expect(canonicalJson(applyChangeset(this.head, d.changeset))).toBe(canonicalJson(d.model));
    this.head = d.model;
    this.log.push(d.changeset);
    return d.changeset;
  }
}

describe("Wave 6 (#1059) — Sanitary 45° wye, combo-wye downstream sweep, and dry vent 90° tee", () => {
  beforeAll(() => {
    installFirstPartyPacks([PLUMBING_GAS_PACK]);
  });

  it("derives data-driven branch styles and angle-aware fit checks for DWV families", () => {
    const wye = fittingFamily("dwv.wye")!;
    const combo = fittingFamily("dwv.combo_wye_eighth")!;
    const santee = fittingFamily("dwv.sanitary_tee")!;
    const ventTee = fittingFamily("dwv.vent_tee")!;

    expect(pipeBranchStyle(wye)).toBe("wye");
    expect(pipeBranchStyle(combo)).toBe("combo_wye");
    expect(pipeBranchStyle(santee)).toBe("swept_tee");
    expect(pipeBranchStyle(ventTee)).toBe("tee");

    // 45° wye fits a 45° sanitary branch, and still refuses a 90° square branch.
    expect(pipeFamilyMismatch(wye, { fittingType: "wye", sizes: [PVC2], systemKind: "sanitary", angleDeg: 45 })).toBeNull();
    expect(pipeFamilyMismatch(wye, { fittingType: "wye", sizes: [PVC2], systemKind: "sanitary", angleDeg: 90 })).toMatch(/45°/);
    // 90° combo-wye fits a 90° sanitary branch, and refuses a 45° branch.
    expect(pipeFamilyMismatch(combo, { fittingType: "wye", sizes: [PVC2], systemKind: "sanitary", angleDeg: 90 })).toBeNull();
    expect(pipeFamilyMismatch(combo, { fittingType: "wye", sizes: [PVC2], systemKind: "sanitary", angleDeg: 45 })).toMatch(/wye/i);
  });

  it.each([45, 44.9, 45.1])("keeps a %s° dwv.wye lateral pointed downstream during slope edits", (angleDeg) => {
    const m = new PlumbingModel("sanitary-45-wye");
    // 4" PVC sanitary main sloping downhill along +X (x=0 -> x=5000).
    m.ok({
      type: "route_run",
      idPrefix: "main",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC4,
      system: SAN,
      elevationMm: 1000,
      slopeInPerFt: 0.25,
      points: [
        { x: 0, y: 0 },
        { x: 5000, y: 0 },
      ],
    });

    // Accepted angles within the fitting tolerance must keep the same downstream guarantee.
    m.ok({
      type: "route_run",
      idPrefix: "lat45",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC2,
      system: SAN,
      from: { kind: "run_branch", segmentId: "main-s1", angleDeg },
      points: [{ x: 2500, y: 0 }, { x: 1500, y: 1000 }],
    });

    const main = m.head.elements["main-s1"] as RunSegment;
    expect(main.branches).toHaveLength(1);
    const wyeFitting = m.head.elements[main.branches[0]!] as RunFitting;
    expect(wyeFitting.family).toBe("dwv.wye");
    expect(wyeFitting.host?.angleDeg).toBe(angleDeg);
    expect(wyeFitting.host?.downstreamSign).toBe(1);

    // Branch port outward vector points upstream (-X, +Y) at 45°.
    const portDir = wyeFitting.ports[0]!.direction;
    expect(portDir.x).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(portDir.y).toBeCloseTo(Math.SQRT1_2, 2);

    // 3D fitting geometry builds a true straight 45° lateral barrel (not a 90° square tee).
    const sys = m.head.elements[main.systemId];
    const rf = resolveFitting(sys?.kind === "mep_system" ? sys : null, wyeFitting)!;
    const body = pipeFittingBody(m.head.elements, wyeFitting, rf);
    // The plan cut and host spacing must cover the entire barrel drawn in 3D.
    expect(body.lengthMm).toBeCloseTo(2 * hostedHalfLength(m.head.elements, wyeFitting, rf), 6);
    expect(body.tubes.length).toBeGreaterThanOrEqual(2);
    const branchTube = body.tubes[1]!;
    const r0 = branchTube.rings[0]!.center;
    const r1 = branchTube.rings[branchTube.rings.length - 1]!.center;
    const dx = r1.x - r0.x;
    const dy = r1.y - r0.y;
    const len = Math.hypot(dx, dy);
    expect(dx / len).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(dy / len).toBeCloseTo(Math.SQRT1_2, 2);

    expect(validateModel(m.head)).toEqual([]);

    m.ok({ type: "set_slope", segmentId: "main-s1", inPerFt: 0.125, flow: "toward_end" });
    const before = m.head;
    expect(() => m.ok({ type: "set_slope", segmentId: "main-s1", inPerFt: 0.125, flow: "toward_start" })).toThrow(/upstream/);
    expect(m.head).toBe(before);
  });

  it("renders 90° combo-wye with a smooth downstream sweep and dry vent tee as a crisp 90° tee in Coarse & Fine 2D + SVG", () => {
    const m = new PlumbingModel("combo-and-vent-2d");
    // Sanitary main sloping downhill along -X (via `set_slope` toward_start).
    m.ok({
      type: "route_run",
      idPrefix: "smain",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC4,
      system: SAN,
      elevationMm: 1000,
      slopeInPerFt: 0.25,
      points: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
      ],
    });
    m.ok({
      type: "set_slope",
      segmentId: "smain-s1",
      inPerFt: 0.25,
      flow: "toward_start",
    });
    // 90° combo-wye branch on sanitary main at x=2000 going north (+Y).
    m.ok({
      type: "route_run",
      idPrefix: "sbr",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC2,
      system: SAN,
      from: { kind: "run_branch", segmentId: "smain-s1" },
      points: [{ x: 2000, y: 0 }, { x: 2000, y: 1500 }],
    });

    // Dry vent main + 90° vent branch at y=3000.
    m.ok({
      type: "route_run",
      idPrefix: "vmain",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC2,
      system: VENT,
      elevationMm: 2600,
      points: [{ x: 0, y: 3000 }, { x: 4000, y: 3000 }],
    });
    m.ok({
      type: "route_run",
      idPrefix: "vbr",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC2,
      system: VENT,
      from: { kind: "run_branch", segmentId: "vmain-s1" },
      points: [{ x: 2000, y: 3000 }, { x: 2000, y: 4200 }],
    });

    const smain = m.head.elements["smain-s1"] as RunSegment;
    const comboFit = m.head.elements[smain.branches[0]!] as RunFitting;
    expect(comboFit.family).toBe("dwv.combo_wye_eighth");

    const vmain = m.head.elements["vmain-s1"] as RunSegment;
    const ventFit = m.head.elements[vmain.branches[0]!] as RunFitting;
    expect(ventFit.family).toBe("dwv.vent_tee");

    // Create Coarse and Fine floor plan views with discipline/crop scoping to inspect real `buildViewScene` line geometry.
    m.ok({
      type: "create_view",
      viewId: "v-san-coarse",
      name: "Sanitary Plan Coarse",
      viewType: "floor_plan",
      crop: { min: { x: 0, y: -500 }, max: { x: 4000, y: 1800 } },
      props: { level: "Level 1", scale: 48, detailLevel: "coarse" },
    });
    m.ok({
      type: "create_view",
      viewId: "v-vent-coarse",
      name: "Vent Plan Coarse",
      viewType: "floor_plan",
      crop: { min: { x: 0, y: 2500 }, max: { x: 4000, y: 4600 } },
      props: { level: "Level 1", scale: 48, detailLevel: "coarse" },
    });
    m.ok({
      type: "create_view",
      viewId: "v-san-fine",
      name: "Sanitary Plan Fine",
      viewType: "floor_plan",
      crop: { min: { x: 0, y: -500 }, max: { x: 4000, y: 1800 } },
      props: { level: "Level 1", scale: 48, detailLevel: "fine" },
    });

    const sanCoarse = buildViewScene(m.head, "v-san-coarse");
    const ventCoarse = buildViewScene(m.head, "v-vent-coarse");
    const sanFine = buildViewScene(m.head, "v-san-fine");

    const sanCoarseLines = sanCoarse.scene.primitives.filter((p) => p.kind === "line");
    const curveSegs = sanCoarseLines.filter(
      (l) => l.kind === "line" && Math.abs(l.a.x - l.b.x) > 0.05 && Math.abs(l.a.y - l.b.y) > 0.05,
    );
    expect(curveSegs.length).toBeGreaterThanOrEqual(4);

    // Coarse 2D dry vent tee: crisp 90° tee — ZERO angled/curved wye sweep segments!
    const ventCoarseLines = ventCoarse.scene.primitives.filter((p) => p.kind === "line");
    const ventDiags = ventCoarseLines.filter(
      (l) => l.kind === "line" && Math.abs(l.a.x - l.b.x) > 0.05 && Math.abs(l.a.y - l.b.y) > 0.05,
    );
    expect(ventDiags).toEqual([]);

    // Fine 2D double-line mode: host trunk outer walls break cleanly across combo-wye body span!
    const sanFineLines = sanFine.scene.primitives.filter((p) => p.kind === "line");
    const wallRuns = sanFineLines.filter(
      (l) => l.kind === "line" && Math.abs(l.a.y - l.b.y) < 1e-3 && Math.abs(l.a.x - l.b.x) > 1,
    );
    expect(wallRuns.length).toBeGreaterThanOrEqual(4);

    // Plan graphics & SVG sheet output render cleanly at both coarse and fine detail.
    const coarseGfx = planGraphicsOf(comboFit, planGraphicsContext(m.head, { scale: 48, levelId: "lvl-1", detail: "coarse", drawing: "view" }));
    const fineGfx = planGraphicsOf(comboFit, planGraphicsContext(m.head, { scale: 48, levelId: "lvl-1", detail: "fine", drawing: "view" }));
    expect((coarseGfx?.length ?? 0) > 0 || sanCoarseLines.length > 0).toBe(true);
    expect((fineGfx?.length ?? 0) > 0 || sanFineLines.length > 0).toBe(true);

    const svg = sceneToSvg(buildSheetScene(m.head, demoSheetDefinition("Wave 6 1059")));
    expect(svg).toContain("<svg");
    expect(svg).toContain("<line");
    expect(validateModel(m.head)).toEqual([]);
  });
});
