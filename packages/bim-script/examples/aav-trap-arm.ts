// SPDX-License-Identifier: Apache-2.0
/**
 * An island sink vented by an air admittance valve (AAV).
 *
 * The valve joins the trap arm it vents: a vent run branches off the top of
 * the sanitary trap arm and rises straight into the valve's inlet. The
 * takeoff is the vent system's fitting, hosted on the sanitary pipe. The trap
 * arm stays one sanitary pipe, drain sizing does not count the vent riser, and
 * vent sizing reads the fixture units the riser vents.
 *
 * A vent may leave a sanitary, grease waste or indirect waste pipe this way.
 * Other systems still branch on their own system, and a sanitary run onto
 * the valve's vent connector is still refused.
 *
 * A second valve, AAV-2 (1½ in.), sits 4 in. straight above the open top of a
 * lavatory's 2 in. drain riser (VPC/IPC 918). One `routes.along` on the vent
 * system joins them, from the riser's open end (`routes.atRunEnd`) to the
 * valve's inlet, with no height and `points: []`: the run goes straight up,
 * through a 2 in. x 1½ in. reducer at the riser's top. A valve below the
 * riser's top, or too close for the shortest straight piece or the reducer,
 * is refused with the reason; one off to the side in plan needs a height and
 * points (two elbows).
 *
 * A third, AAV-3, sits 6 in. above a lavatory riser whose top is an elbow
 * turning into its trap arm. `routes.branch({ trunk: <riser>, face: "top",
 * to: <valve inlet> })` makes that elbow the sanitary tee (the riser running
 * on just past the arm's branch) and rises straight up into the valve.
 *
 * These are connection details. P-001 also models a shared vented stack. This
 * script leaves the drains open and does not establish a path to open air.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- aav-trap-arm`.
 */
import { building, checks, defineScript, equipment, parts, plumbing, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(600 + x), y: ft(600 + y) });

export default defineScript({
  kind: "route",
  notes: { publicNote: "Vent an island sink with an air admittance valve joined to its trap arm." },
  reads: { levels: true, kinds: ["mep_system", "part_type", "run_segment", "run_fitting"], calc: ["plumbing.size_system"] },
  parameters: {},
  run(ctx) {
    // Saving a type by an existing id can replace it throughout the project.
    const sinkTypeId = "example.aav.island-sink";
    const valveTypeId = "example.aav.valve";
    const smallValveTypeId = "example.aav.valve-1-1-2";
    for (const id of [sinkTypeId, valveTypeId, smallValveTypeId]) {
      if (ctx.model.find(id)) throw new Error(`The project already has ${id}. Run this example on a fresh demo or choose unused type ids.`);
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const pipe = routes.pipe(units.in(2), "pvc");
    const sanitary = { id: "aav-example-san", kind: "sanitary", name: "Sanitary (AAV example)" } as const;
    const vent = { id: "aav-example-vent", kind: "vent", name: "Vent (AAV example)" } as const;

    // An island sink has a waste outlet and no vent port of its own; the valve has one vent inlet, facing down.
    const sinkType = parts.part("Kitchen sink", { type: "Island, 2 DFU", category: "plumbing_fixture" });
    sinkType.box({ length: units.in(30), width: units.in(18), height: units.in(8) });
    sinkType.connector("bottom", { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", shape: "round", diameter: units.in(2), flow: 2, flowDirection: "out" });
    const valveType = parts.part("Air admittance valve", { type: "2 in.", category: "generic" });
    valveType.box({ length: units.in(3), width: units.in(3), height: units.in(3) });
    valveType.connector("bottom", { id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", shape: "round", diameter: units.in(2), flowDirection: "in" });
    const smallValveType = parts.part("Air admittance valve", { type: "1½ in.", category: "generic" });
    smallValveType.box({ length: units.in(3), width: units.in(3), height: units.in(3) });
    smallValveType.connector("bottom", { id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", shape: "round", diameter: units.in(1.5), flowDirection: "in" });
    ctx.edit({
      type: "save_part_types",
      label: "Island sink and air admittance valves",
      types: [
        { typeId: sinkTypeId, definition: sinkType.build() },
        { typeId: valveTypeId, definition: valveType.build() },
        { typeId: smallValveTypeId, definition: smallValveType.build() },
      ],
    });

    // The sink 3 ft up; its tailpiece drops to the trap arm 18 in. above the floor, which runs 6 ft at 1/4 in per ft.
    const sink = equipment.place(ctx, { level, type: sinkTypeId, at: at(0, 0), height: ft(3), mark: "KS-AAV" });
    const drain = routes.along(ctx, { level, domain: "pipe", size: pipe, system: sanitary, from: sink.connector("waste"), height: ft(1.5), slope: { rise: units.in(0.25), per: ft(1) }, points: [at(0, 0), at(6, 0)] });
    const trapArm = drain.segment(2);

    // The valve sits over the trap arm, 2 ft along it and 1 ft above it.
    const valve = equipment.place(ctx, { level, type: valveTypeId, at: at(2, 0), height: ft(2.5), mark: "AAV-1" });

    // The vent riser: off the top of the sanitary trap arm, on the vent system, straight up into the valve.
    const riser = routes.branch(ctx, { trunk: trapArm, face: "top", level, domain: "pipe", size: pipe, system: vent, height: ft(2), to: valve.connector("vent_in") });

    const open = checks.openEnds(ctx, { ids: [valve.id] });
    if (open.total > 0) throw new Error(`${open.summary}: the valve's vent inlet should be connected.`);
    // Vent sizing (2021 plumbing code) now has something to read: the 2 DFU the riser vents.
    const sized = plumbing.sizeSystem(ctx, { system: vent.id, plumbingEdition: "2021" });
    if (!sized.ok) throw new Error(sized.summary);
    ctx.report("aav", { valve: valve.id, trapArm, ventRiser: riser.segment(1), openEndsOnValve: open.total, ventedDfu: sized.totalLoad ?? null, ventRiserSizing: sized.proposals.map((p) => ({ segment: p.segmentId, drawn: p.currentLabel, least: p.proposedLabel, governs: p.governs })) });

    // AAV-2 straight on the open top of a lavatory's 2 in. drain riser, on its own pair of systems.
    const lavSanitary = { id: "aav-example-lav-san", kind: "sanitary", name: "Sanitary (AAV on riser top)" } as const;
    const lavVent = { id: "aav-example-lav-vent", kind: "vent", name: "Vent (AAV on riser top)" } as const;
    // The riser from 1 ft up to its open top at 2'-4 9/16"; the valve 4 in. straight above that top.
    const lav = at(4.5, 1.5);
    const top = units.in(28.5625);
    const lavRiser = routes.along(ctx, { level, domain: "pipe", size: pipe, system: lavSanitary, height: ft(1), points: [lav, { ...lav, height: top }] });
    const topValve = equipment.place(ctx, { level, type: smallValveTypeId, at: lav, height: units.in(28.5625 + 4), mark: "AAV-2" });
    // Straight up from the riser's open top into the valve's inlet: no height, no points; the kernel adds the reducer.
    const topVent = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(units.in(1.5), "pvc"), system: lavVent, from: routes.atRunEnd(lavRiser.segment(1), "end"), to: topValve.connector("vent_in"), points: [] });
    const openTop = checks.openEnds(ctx, { ids: [topValve.id] });
    if (openTop.total > 0) throw new Error(`${openTop.summary}: AAV-2's vent inlet should be connected.`);
    const piece = ctx.model.find(topVent.segment(1));
    if (piece?.kind !== "run_segment") throw new Error("The vent pipe onto the riser's top was not made.");
    const rise = ((piece.end as { z: number }).z - (piece.start as { z: number }).z) / 25.4;
    ctx.report("aav-on-riser-top", { valve: topValve.id, riser: lavRiser.segment(1), ventPipe: topVent.segment(1), ventPipeRiseIn: Math.round(rise * 100) / 100, reducerAtRiserTop: (piece.links as { start?: { elementId: string } }).start?.elementId ?? null, openEndsOnValve: openTop.total });

    // AAV-3 over a riser whose top turns into the lavatory's trap arm: turn at 2 ft, then pitch the 2 ft arm back toward the riser at 1/4 in. per ft.
    const lav3 = at(8, 1.5);
    const lavDrain = routes.along(ctx, { level, domain: "pipe", size: pipe, system: lavSanitary, height: ft(1), slope: { rise: units.in(0.25), per: ft(1) }, flow: "against_points", points: [lav3, { ...lav3, height: ft(2) }, at(10, 1.5)] });
    const elbowValve = equipment.place(ctx, { level, type: smallValveTypeId, at: lav3, height: ft(2.5), mark: "AAV-3" });
    // The top elbow becomes the sanitary tee; the vent rises straight up out of the riser into the valve.
    const teeVent = routes.branch(ctx, { trunk: lavDrain.segment(1), face: "top", level, domain: "pipe", size: routes.pipe(units.in(1.5), "pvc"), system: lavVent, to: elbowValve.connector("vent_in") });
    const openTee = checks.openEnds(ctx, { ids: [elbowValve.id] });
    if (openTee.total > 0) throw new Error(`${openTee.summary}: AAV-3's vent inlet should be connected.`);
    const tee = ctx.model.ofKind("run_fitting").find((f) => f.host?.segmentId === lavDrain.segment(1));
    ctx.report("aav-over-riser-elbow", { valve: elbowValve.id, riser: lavDrain.segment(1), tee: tee ? { id: tee.id, family: tee.family ?? null, label: tee.label } : null, ventPipe: teeVent.segment(1), openEndsOnValve: openTee.total });
    ctx.label("AAV-1 on the trap arm of KS-AAV; AAV-2 on a lavatory riser's open top; AAV-3 over a riser's top tee");
  },
});
