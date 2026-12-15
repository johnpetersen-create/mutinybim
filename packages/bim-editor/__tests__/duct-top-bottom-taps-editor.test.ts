/**
 * @jest-environment jsdom
 *
 * #1062 — Editor tests for rectangular vertical riser `+` tee handles and
 * 2D plan top/bottom tap-face selection during interactive duct routing.
 */
import * as kernelModule from "@permitzip/bim-kernel";
import {
  DEFAULT_SETTINGS,
  ROUTING_TAP_FACES_FEATURE,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type RunFitting,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import { teeHandleSides } from "../src/editor/plus-tee";
import { ModelSession } from "../src/editor/model-session";
import { DEFAULT_ROUTE, takeoffFamiliesFor } from "../src/editor/route-config";

const FT = 304.8;
const IN = 25.4;
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air" };
const ALL_PACKS = PackSet.create(FIRST_PARTY_ADDONS);

function commit(m: ModelState, command: Command): ModelState {
  const r = withPackSet(ALL_PACKS, () => withUpgradePolicy(() => true, () => executeCommand(m, command)));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return { ...r.model, revision: (m.revision + 1) as Revision };
}

function headlessSession(initial: ModelState) {
  const container = document.createElement("div");
  const session = new ModelSession(
    container,
    { id: "eng", name: "Engineer", kind: "human" },
    {} as unknown as ConstructorParameters<typeof ModelSession>[2],
    async () => null,
  );
  const internal = session as unknown as {
    kernel: typeof kernelModule;
    view: ModelState;
    accepted: ModelState;
    submit: (cmd: Command) => string | null;
    redraw: () => void;
    canEdit: () => boolean;
  };
  internal.kernel = kernelModule;
  internal.view = initial;
  internal.accepted = initial;
  internal.canEdit = () => true;
  internal.redraw = () => {};
  internal.submit = (cmd: Command) => {
    const res = withPackSet(ALL_PACKS, () => withUpgradePolicy(() => true, () => executeCommand(internal.view, cmd)));
    if (!res.ok) return res.error.message;
    internal.view = { ...res.model, revision: (internal.view.revision + 1) as Revision };
    internal.accepted = internal.view;
    return null;
  };
  return { session, getModel: () => internal.view };
}

describe("#1062 editor rectangular riser + handles and 2D tap-face toggle", () => {
  it.each([0, 1, 90])("teeHandleSides + elbow_to_tee works on a 600x300 rectangular riser rotated %s° without rotating the section", (angleDeg) => {
    const rad = (angleDeg * Math.PI) / 180;
    const corner = { x: Math.round(Math.cos(rad) * 4000 * 1000) / 1000, y: Math.round(Math.sin(rad) * 4000 * 1000) / 1000 };
    let m: ModelState = { modelId: `ed-riser-${angleDeg}`, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "route_run",
      idPrefix: "r",
      levelId: "L1",
      domain: "duct",
      size: { shape: "rect", width: 600, height: 300 },
      elevationMm: 4000,
      system: SA,
      points: [{ x: 0, y: 0 }, corner, { x: corner.x, y: corner.y, elevationMm: 1000 }],
    });
    const elbow = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow")!;
    const beforeAxis = kernelModule.segmentWidthAxis(m.elements, m.elements["r-s2"] as kernelModule.RunSegment);
    const sides = teeHandleSides(m.elements, elbow, kernelModule, [ROUTING_TAP_FACES_FEATURE, "routing:plus_every_run"]);
    const riserSide = sides.find((s) => !s.face && s.label.includes("through the corner"));
    expect(riserSide).toBeDefined();
    m = commit(m, { type: "elbow_to_tee", fittingId: elbow.id, through: riserSide!.port, idPrefix: "plus" });
    const afterAxis = kernelModule.segmentWidthAxis(m.elements, m.elements["r-s2"] as kernelModule.RunSegment);
    expect(Math.abs(afterAxis.x * beforeAxis.x + afterAxis.y * beforeAxis.y)).toBeCloseTo(1, 5);
  });

  it("takeoffFamiliesFor exposes SMACNA rectangular tee, vaned tee, bullhead tee, and pants wye", () => {
    const ids = withPackSet(ALL_PACKS, () => takeoffFamiliesFor({ ...DEFAULT_ROUTE, kind: "duct", shape: "rect" }).map((f) => f.id));
    expect(ids).toEqual(expect.arrayContaining(["duct.tee.rect", "duct.tee.rect_vanes", "duct.tee.bullhead", "duct.wye.pants"]));
  });

  it("ModelSession routes a bottom-face branch from 2D plan when tapFace is set to bottom", () => {
    let m: ModelState = { modelId: "ed-tapface", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m = commit(m, {
      type: "route_run",
      idPrefix: "trunk",
      levelId: "L1",
      domain: "duct",
      size: { shape: "rect", width: 24 * IN, height: 12 * IN },
      elevationMm: 12 * FT,
      system: SA,
      points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }],
    });

    const { session, getModel } = headlessSession(m);
    session.armRoute({
      domain: "duct",
      levelId: "L1",
      elevationMm: 9 * FT,
      size: { shape: "rect", width: 12 * IN, height: 8 * IN },
      system: SA,
      riseStyle: "vertical",
      tapFace: "bottom",
    });
    // Click on the trunk in 2D plan, then a second point 10 ft South at 9'-0".
    const startMsg = session.clickRouteOnDrawing({ x: 10 * FT, y: 0 }, false, null, { segmentId: "trunk-s1", at: { x: 10 * FT, y: 0, z: 12 * FT } });
    expect(startMsg).toContain("bottom of the");
    session.clickRouteOnDrawing({ x: 10 * FT, y: -10 * FT }, false, null, null);
    const msg = session.finishRoute();
    expect(msg).toBe("Routed.");
    const tap = Object.values(getModel().elements).find(
      (e): e is RunFitting => e.kind === "run_fitting" && e.host?.segmentId === "trunk-s1",
    );
    expect(tap?.host?.face).toBe("bottom");
  });
});
