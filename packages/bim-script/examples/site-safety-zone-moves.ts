/**
 * Operational site-safety zones checked against moves (#1541):
 *
 * 1. A 22 t excavator's 2.83 m tail-swing circle during a dig (`swing_sector`,
 *    `trigger: "slewing"`): excludes `people`, permits `signaller`, active only
 *    during the dig window.
 * 2. A site pedestrian route (`pedestrian_route`, excludes `machines`) checked
 *    against a reversing haul truck (`vehicle` move with negative length).
 *
 * Run it: `npm run example -- site-safety-zone-moves`.
 */
import { building, checks, civil, defineScript, units } from "@permitzip/bim-script";

const m = units.m;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const level = ctx.model.levels().find((l) => l.name === "Level 1")?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: m(0) });

    // 1. 22 t excavator tail-swing circle (2.83 m radius), live during the dig shift when slewing.
    const tailSwing = civil.createSafetyZone(ctx, {
      id: "zone-excavator-tail-swing",
      name: "22t excavator tail-swing circle",
      kind: "swing_sector",
      level,
      circle: { center: { x: m(10), y: m(10) }, radius: m(2.83) },
      top: m(3.2),
      from: "2027-04-01T07:00Z",
      to: "2027-04-01T17:00Z",
      rules: [
        { subject: "people", policy: "exclude" },
        { subject: "signaller", policy: "permit" },
      ],
      trigger: "slewing",
    });

    // 2. Pedestrian route across the yard, excluding machines during site hours.
    const walkway = civil.createSafetyZone(ctx, {
      id: "zone-yard-walkway",
      name: "North yard pedestrian route",
      kind: "pedestrian_route",
      level,
      outline: [
        { x: m(20), y: m(6) },
        { x: m(23), y: m(6) },
        { x: m(23), y: m(16) },
        { x: m(20), y: m(16) },
      ],
      top: m(2.5),
      from: "2027-04-01T07:00Z",
      to: "2027-04-01T17:00Z",
      rules: [{ subject: "machines", policy: "exclude" }],
      trigger: "always",
    });

    const workerStanding = { kind: "standing" as const, level, at: { x: m(12.1), y: m(10) } };

    // General worker inside the 2.83 m tail-swing circle while slewing during the dig: BREACHED.
    const workerDuringDig = await checks.safetyZones(ctx, {
      subject: { category: "people" },
      motion: workerStanding,
      when: { at: "2027-04-01T10:00Z" },
      activeTriggers: ["slewing"],
    });

    // Signaller at the exact same spot while slewing: PERMITTED.
    const signallerDuringDig = await checks.safetyZones(ctx, {
      subject: { category: "people", role: "signaller" },
      motion: workerStanding,
      when: { at: "2027-04-01T10:00Z" },
      activeTriggers: ["slewing"],
    });

    // Same worker after the dig window closes: CLEAR.
    const workerAfterDig = await checks.safetyZones(ctx, {
      subject: { category: "people" },
      motion: workerStanding,
      when: { at: "2027-04-01T18:30Z" },
      activeTriggers: ["slewing"],
    });

    // Haul truck reversing across the pedestrian route during site hours: BREACHED.
    const reversingTruck = await checks.safetyZones(ctx, {
      subject: { category: "machines" },
      motion: {
        kind: "vehicle",
        levelId: level,
        vehicle: {
          wheelbase: m(3.8),
          maxSteerDeg: 35,
          pieces: [{ id: "body", x: [m(-1.2), m(4.6)], y: [m(-1.25), m(1.25)], z: [m(0.3), m(3.0)] }],
        },
        start: { x: m(27), y: m(11), headingDeg: 0 },
        segments: [{ kind: "straight", length: m(-8) }],
      },
      when: { at: "2027-04-01T10:00Z" },
    });

    ctx.report("Created safety zones", [
      { id: tailSwing.id, kind: tailSwing.kind, trigger: tailSwing.trigger, rules: tailSwing.rules },
      { id: walkway.id, kind: walkway.kind, trigger: walkway.trigger, rules: walkway.rules },
    ]);
    ctx.report("Safety zone checks", [
      { case: "Worker in 2.83 m tail-swing (slewing, live)", state: workerDuringDig.state, witness: workerDuringDig.breaches[0]?.zoneId ?? null, summary: workerDuringDig.breaches[0]?.summary ?? "clear" },
      { case: "Signaller in 2.83 m tail-swing (slewing, live)", state: signallerDuringDig.state, permitted: signallerDuringDig.permitted.map((p) => p.zoneId) },
      { case: "Worker in 2.83 m tail-swing (after shift)", state: workerAfterDig.state, breaches: workerAfterDig.breaches.length },
      { case: "Reversing truck across pedestrian route (live)", state: reversingTruck.state, witness: reversingTruck.breaches[0]?.zoneId ?? null, enterMm: reversingTruck.breaches[0]?.witness.enterMm ?? null, summary: reversingTruck.breaches[0]?.summary ?? "clear" },
    ]);
    ctx.note({ publicNote: "Add excavator tail-swing and pedestrian route safety zones and verify move checks." });
  },
});
