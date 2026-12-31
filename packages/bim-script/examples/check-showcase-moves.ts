// SPDX-License-Identifier: Apache-2.0
/**
 * The three moves on Showcase sheet G-451, checked where they stand.
 *
 * FORKLIFT-A drives ahead under a rail its carriage can't pass. DOOR-A swings
 * into a column. TRUCK-A turns left, and its counterweight swings right into a
 * pallet. Each answer names a confirmed contact. The clear distance or
 * angle covers the whole path up to that limit. If something could get
 * in the way sooner, the first contact stays unknown.
 *
 * For the stand beside DOOR-A, run check-turn-supports.
 * It reads the Showcase and changes nothing. Move RAIL-A, COLUMN-A or
 * PALLET-A1, then run it again. The Showcase also holds things a check can't
 * read yet, so a move with no confirmed contact reads "not-proven".
 *
 * Run it: `npm run example -- check-showcase-moves`.
 */
import { checks, defineScript, units, type VehicleCheckSpec } from "@permitzip/bim-script";

const { mm } = units;
const angle = (deg: number) => units.of("angle", deg, "deg");
const span = (from: number, to: number) => [mm(from), mm(to)] as const;

/** Boxes round the truck, measured from the middle of its front axle: x ahead, y left. They start above the floor, because touching counts as contact. */
const truck: VehicleCheckSpec["vehicle"] = {
  wheelbase: mm(1650),
  maxSteerDeg: 75,
  pieces: [
    { id: "forks", x: span(450, 1520), y: span(-300, 300), z: span(10, 50) },
    { id: "mast", x: span(230, 450), y: span(-500, 500), z: span(100, 2100) },
    { id: "chassis", x: span(-1900, 230), y: span(-560, 560), z: span(10, 960) },
    { id: "counterweight", x: span(-2100, -1450), y: span(-570, 570), z: span(200, 1050) },
    { id: "overhead guard", x: span(-1520, 180), y: span(-540, 540), z: span(960, 2150) },
  ],
};

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked the forklift, door and truck on Showcase sheet G-451." },
  // A check that hasn't read everything can't say what is in the way.
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const parts = ctx.model.ofKind("part");
    const [liftTruck, doorA, lorry] = ["FORKLIFT-A", "DOOR-A", "TRUCK-A"].map((mark) => parts.find((part) => part.mark === mark));
    if (!liftTruck || !doorA || !lorry) {
      ctx.report("Open Showcase", "Use the forklift, door and truck on G-451 for this check.");
      return;
    }
    const named = (id: string | undefined) => parts.find((part) => part.id === id)?.mark ?? id ?? "Nothing found in the way.";

    const forklift = await checks.move(ctx, { kind: "slide", partId: liftTruck.id, localAxis: [0, 1, 0], from: mm(0), to: mm(7000), restsOn: ["showcase-moves-floor"] });
    ctx.report("FORKLIFT-A drives 7,000 mm ahead", {
      state: forklift.state, meets: named(forklift.contacts[0]?.obstacleId), afterMm: forklift.contacts[0]?.enterMm ?? null,
      clearToMm: forklift.clearBeforeMm, firstContactMm: forklift.firstContactMm, unresolvedCount: forklift.unresolved.length,
    });

    // PLAY-1 is the native round assembly drawn on G-441. It is far from
    // this drive. Report actual saved-pose coverage, not a contact witness.
    const parked = parts.find((part) => part.mark === "PLAY-1");
    const parkedCoverage = parked && forklift.coverage.find((row) => row.id === parked.id);

    // The pivot shoe touches the slab. Name that support so the column still stops the swing.
    const door = await checks.move(ctx, { kind: "turn", partId: doorA.id, localAxis: [0, 0, 1], from: angle(0), to: angle(90), restsOn: ["showcase-moves-floor"] });
    ctx.report("DOOR-A swings 90 degrees open", {
      state: door.state, meets: named(door.contacts[0]?.obstacleId),
      contactFromDeg: door.contacts[0]?.loDeg ?? null, touchingByDeg: door.contacts[0]?.hiDeg ?? null,
      clearToDeg: door.prefix.travelDeg, firstContactDeg: door.firstContactDeg, unresolvedCount: door.unresolved.length,
    });

    const turn = await checks.move(ctx, {
      kind: "vehicle", vehicle: truck, partId: lorry.id, levelId: lorry.levelId,
      start: { x: mm(lorry.position.x), y: mm(lorry.position.y), headingDeg: 0 },
      segments: [{ kind: "straight", length: mm(1500) }, { kind: "arc", radius: mm(1800), side: "left", deg: 90 }, { kind: "straight", length: mm(1000) }],
    });
    const hit = turn.contacts[0];
    ctx.report("TRUCK-A turns left", {
      state: turn.state, meets: named(hit?.obstacleId), with: hit?.piece ?? null,
      contactFromMm: hit?.clearBeforeMm ?? null, touchingByMm: hit?.touchesByMm ?? null,
      clearToMm: turn.clearBeforeMm, firstContact: turn.firstContact, unresolvedCount: turn.unresolved.length,
    });
    // The fire truck route on the site plan is a study line. Show its
    // coverage separately from the physical pallet that stops TRUCK-A.
    const route = turn.coverage.find((row) => row.id === "fl-swept-fire");
    if (route) ctx.report("Fire apparatus route on the site plan", {
      id: route.id, grade: route.grade, reason: route.reason,
      unresolved: turn.unresolved.includes(route.id),
    });
    if (parked && parkedCoverage) ctx.report("PLAY-1, parked round assembly on G-441", {
      part: parked.mark, grade: parkedCoverage.grade, reason: parkedCoverage.reason,
      unresolved: forklift.unresolved.includes(parked.id),
      contacts: forklift.contacts.filter((contact) => contact.obstacleId === parked.id).length,
    });
  },
});
