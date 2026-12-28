import { evaluateAlignmentFrame } from "@permitzip/bim-kernel";
import { BRIDGE_COMMAND, decodeBridgeAlignment, type BridgeAccessoryRecord } from "@permitzip/bim-pack-bridge";
import { alignmentId, Detail, halfLength, levelId, plan, radius } from "../../bim-pack-bridge/examples/landwasser/geometry";
import type { Extension, Landwasser } from "../../bim-pack-bridge/examples/landwasser/model";
import { Scenery } from "../../bim-pack-bridge/examples/landwasser/scenery";
import { RAIL_COMMAND as R, RAIL_PACK } from "../src";

const approachLength = 54_000;

function infrastructure(scene: Landwasser) {
  scene.apply({ type: BRIDGE_COMMAND.createAlignment, id: "approach", name: "Albula · approach tangent", levelId,
    railHeadDistanceMm: 1070,
    horizontal: [{ kind: "line", startPoint: plan(halfLength), startDirectionRad: halfLength / radius, lengthMm: approachLength }],
    vertical: [{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: approachLength, startHeightMm: 0, startGradient: -0.024 }],
  });
  scene.material("project.track", "Track slab and rails", "#818a92", "concrete");
  const fittings: BridgeAccessoryRecord[] = [];
  for (const bridge of [true, false]) {
    const axis = bridge ? alignmentId : "approach";
    const length = bridge ? 2 * halfLength : approachLength;
    const trackId = "track-" + axis;
    scene.apply({ type: R.createTrackCorridor, id: trackId, levelId, alignmentId: axis, name: "Albula · " + axis,
      startDistanceMm: 0, endDistanceMm: length, gaugeMm: 1000, railProfile: "54E1", designSpeedKmh: 30,
      stepMm: 1000, ...(bridge ? { trackForm: "slab", ballastTopWidthMm: 2560 }
        : { trackForm: "ballasted", ballastDepthMm: 750, ballastTopWidthMm: 2800 }) });
    scene.finish(trackId, "project.track");
    for (let i = 0; i < (bridge ? 9 : 3); i++) {
      const id = "mast-" + axis + "-" + i;
      const station = (bridge ? 3000 : 14000) + 17000 * i;
      scene.apply({ type: R.placeOleStructure, id, mark: id, levelId, alignmentId: axis, distanceAlongMm: station,
        voltageKv: 11, mastWidthMm: 160, cantileverArmMm: 2620, offsetLateralMm: 2020,
        ...(bridge ? { structureType: "bridge_mount", foundationType: "bridge_anchor", mastHeightMm: 7350, offsetVerticalMm: -480 }
          : { structureType: "single_mast", foundationType: "piled", mastHeightMm: 7790, offsetVerticalMm: -920 }) });
      scene.finish(id, "project.iron");
      if (bridge) {
        const s = station - halfLength, stagger = i % 2 ? -130 : 130;
        const arm = new Detail();
        arm.box(s - 50, s + 50, -470, 2020, 6260, 6360);
        arm.box(s - 36, s + 36, -380, 2020, 5175, 5240);
        arm.box(s - 55, s + 55, stagger - 33, stagger + 33, 5110, 5180);
        arm.box(s - 38, s + 38, stagger - 33, stagger + 33, 6170, 6280);
        arm.box(s - 195, s + 195, 1810, 2230, -480, -120);
        fittings.push(arm.record("arm-" + i, "Registration arm " + (i + 1), "accessory", "project.iron"));
      }
    }
    const wireId = "catenary-" + axis;
    scene.apply({ type: R.createOleWireSpan, id: wireId, levelId, name: "Contact and messenger · " + axis,
      alignmentId: axis, startDistanceMm: bridge ? 3000 : 0, endDistanceMm: length,
      contactHeightMm: 5130, systemHeightMm: 1070, mastSpacingMm: 17000, staggerMm: 130,
      dropperSpacingMm: 4200, catenarySagMm: 210 });
    scene.finish(wireId, "project.iron");
  }
  for (let i = 0; i < 236; i++) {
    const s = (i + 0.5) * 2 * halfLength / 236 - halfLength;
    const seat = new Detail();
    for (const y of [-535, 535]) seat.box(s - 115, s + 115, y - 141, y + 141, -180, -172);
    fittings.push(seat.record("seat-" + i, "Direct fixation plate pair " + (i + 1), "fastener", "project.iron"));
  }
  scene.accessories(fittings);
}

/** Three inline part types, all drawn in local Z-up metres. The intermediate coach is reused three times. */
function coach(cab: -1 | 0 | 1) {
  const mesh = new Scenery();
  const red = "#ec1c15", cherry = "#991914", ivory = "#fff2d5", glass = "#142d39";
  const rim = "#536576", rubber = "#111c20", steel = "#869295";
  mesh.box(rubber, [0, 0, 0.71], [14, 2.25, 0.48]);
  mesh.box(cherry, [0, 0, 1.03], [14.52, 2.52, 0.46]);
  mesh.box(red, [0, 0, 2.34], [14.52, 2.64, 2.43]);
  mesh.box(ivory, [0, 0, 1.57], [14.54, 2.65, 0.128]);
  mesh.box(rim, [0, 0, 3.66], [14.4, 2.45, 0.25]);
  mesh.box(steel, [0, 0, 3.8], [14.22, 2.18, 0.13]);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      const x = (i - 3.5) * 1.355;
      mesh.box(rubber, [x, 1.33 * side, 2.57], [1.272, 0.048, 1.26]);
      mesh.box(glass, [x, 1.35 * side, 2.58], [1.168, 0.034, 1.14]);
      mesh.box(rim, [x, 1.37 * side, 3.04], [1.16, 0.009, 0.118]);
      mesh.box(rim, [x - 0.36, 1.37 * side, 2.53], [0.042, 0.012, 1.04]);
    }
    for (const end of [-1, 1]) {
      const x = end * 6.28;
      mesh.box(cherry, [x, 1.32 * side, 2.07], [1.13, 0.027, 2.43]);
      mesh.box(red, [x, 1.34 * side, 2.05], [1.03, 0.032, 2.35]);
      mesh.box(glass, [x, 1.36 * side, 2.62], [0.75, 0.03, 0.96]);
      mesh.box(steel, [x, 1.34 * side, 0.85], [1.13, 0.13, 0.09]);
    }
    mesh.box(rubber, [side * 5.13, 0, 0.53], [2.55, 1.92, 0.34]);
    for (const dx of [-0.78, 0.78]) {
      const x = side * 5.13 + dx;
      for (const y of [-0.535, 0.535]) mesh.rod(rubber, [x, y - 0.1, 0.34], [x, y + 0.1, 0.34], 0.34, 20);
    }
    if (cab) {
      mesh.box(glass, [cab * 7.30, side * 0.574, 2.64], [0.1, 1.07, 1.16]);
      mesh.box(ivory, [cab * 7.31, side * 0.83, 1.34], [0.12, 0.36, 0.19]);
      const y = side * 0.43;
      mesh.rod(rubber, [-1.3, y, 3.85], [0.2, y, 4.44], 0.055);
      mesh.rod(rubber, [0.2, y, 4.44], [-1.31, y, 5.08], 0.04);
    }
  }
  if (cab !== 1) mesh.box(rubber, [7.52, 0, 2.15], [0.7, 2.18, 2.66]);
  if (cab) {
    mesh.rod(rubber, [-1.31, -0.85, 5.08], [-1.31, 0.85, 5.08], 0.055);
    mesh.box(ivory, [cab * 7.3, 0, 1.6], [0.1, 2.54, 0.12]);
  }
  for (const x of [-4.7, 4.7]) mesh.box(rim, [x, 0, 3.95], [1.42, 1.67, 0.22]);
  return mesh;
}

function train(scene: Landwasser) {
  const spec = decodeBridgeAlignment(scene.model.elements[alignmentId])?.alignmentSpec;
  if (!spec) throw new Error("Missing viaduct alignment");
  for (const cab of [-1, 0, 1] as const) {
    scene.visual("coach-" + (cab + 1), cab ? "Driving cab " + (cab < 0 ? "A" : "B") : "Panorama coach",
      coach(cab), [14520, 2640, 3870], [0, 0, 1935]);
  }
  // The chord between bogies places a rigid car slightly inside the alignment.
  for (let i = 0; i < 5; i++) {
    const station = halfLength - 42200 + i * 15050;
    const a = evaluateAlignmentFrame(spec, station - 5130).origin;
    const b = evaluateAlignmentFrame(spec, station + 5130).origin;
    scene.place(i === 0 ? "coach-0" : i === 4 ? "coach-2" : "coach-1", "RhB-" + (i + 1),
      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI);
  }
}

export const landwasserRail: Extension = { pack: RAIL_PACK, infrastructure, scenery: train };
