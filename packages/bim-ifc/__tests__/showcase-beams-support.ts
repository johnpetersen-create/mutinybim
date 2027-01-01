// SPDX-License-Identifier: Apache-2.0
import type { Beam } from "@permitzip/bim-kernel";

/** Preserve the original inventory and identify the extra steel by model ID,
 * so a missing campus beam cannot be masked by an extra demonstration beam. */
export function showcaseBeamInventory(originals: readonly Beam[]) {
  const edge = originals.find((beam) => beam.id === "pc-edge");
  if (!edge) throw new Error("Missing S-601 edge beam");
  // S-535 has four level plates and two pitched rafters. Match by ID before partitioning by slope.
  const plates = originals.filter((beam) => beam.id.startsWith("s535-plate-"));
  const rafters = originals.filter((beam) => beam.id.startsWith("s535-rafter-"));
  expect(plates.map((b) => b.id).sort()).toEqual(["s535-plate-high-lower", "s535-plate-high-upper", "s535-plate-low-lower", "s535-plate-low-upper"]);
  expect(rafters.map((b) => b.id).sort()).toEqual(["s535-rafter-1", "s535-rafter-2"]);
  const level = originals.filter((beam) => beam !== edge && !rafters.includes(beam));
  const clearance = level.filter(b => b.groupId === "group-g464-round-clearance");
  expect(clearance.map(b => [b.id, b.classId])).toEqual([["g464-beam-b1", "struct.beam"]]);
  const secondaryBay = level.filter((b) => b.groupId === "group-s605-secondary-girder");
  expect(secondaryBay.map((b) => b.id).sort()).toEqual(["s605-beam-b1", "s605-beam-b2", "s605-beam-b3", "s605-beam-g1"]);
  // S-509's envelope must keep its own identity and stay outside the rolled-steel count.
  const envelopes = level.filter(b => b.classId === "struct.steel_joist");
  expect(envelopes.map(b => [b.id, b.groupId])).toEqual([["s509-j1", "group-s509-annotation"]]);
  const annotationBay = level.filter((b) => b.groupId === "group-s509-annotation" && !envelopes.includes(b));
  expect(annotationBay.map((b) => b.id).sort()).toEqual(["s509-g1", "s509-g2", "s509-g3", "s509-g4"]);
  const statedBay = level.filter((b) => b.groupId === "group-s533-own-sections");
  expect(statedBay.map((b) => b.id)).toEqual(["s533-beam-1"]);
  const tubes = level.filter(b => b.groupId === "group-s510-hss-tubes");
  expect(tubes.map(b => b.id).sort()).toEqual(["s510-bar", "s510-tube-beam"]);
  const purlins = level.filter((b) => b.groupId === "group-m318-panels");
  expect(purlins.map((b) => b.id).sort()).toEqual(["m318-purlin-1a", "m318-purlin-1b", "m318-purlin-2a", "m318-purlin-2b"]);
  const deck = level.filter(b => b.groupId === "group-s658-metal-deck");
  expect(deck.map(b => b.id).sort()).toEqual(["s658-b1", "s658-b2", "s658-b3", "s658-b4", "s658-b5", "s658-g1", "s658-g2"]);
  const shearPlate = level.filter((b) => b.groupId === "group-s545-shear-plate");
  expect(shearPlate.map((b) => b.id)).toEqual(["s545-beam"]);
  const studyBeams = [...shearPlate, ...deck, ...secondaryBay, ...annotationBay, ...statedBay, ...tubes, ...purlins];
  for (const beam of studyBeams) expect(beam.classId).toBe("struct.beam_steel");
  // S-602 uses material-tagged rectangular beams without catalogue sections.
  // They must keep their geometry without inflating the classified steel count.
  const connectivity = level.filter((beam) => beam.groupId === "group-s602-steel-bay");
  expect(connectivity.map((beam) => beam.id).sort()).toEqual(["st-b-1", "st-b-2", "st-b-3", "st-g-1", "st-g-2", "st-girt-1"]);
  // S-522's stretched joists and girder have rectangular sections. Check
  // their axes separately and never add them to the steel conversion count.
  const stretched = level.filter((beam) => beam.id.startsWith("s522-"));
  expect(stretched.map((beam) => beam.id).sort()).toEqual(["s522-girder", "s522-joist-long", "s522-joist-short"]);
  const moved = level.filter((beam) => beam.id.startsWith("s532-"));
  expect(moved.map((beam) => beam.id).sort()).toEqual(["s532-girder", "s532-girder2"]);
  // A-203's two rectangular beams under its shed roofs and A-204's header in
  // its stud wall carry no class or section. Check their size and axes separately, outside the steel count.
  const shell = level.filter((beam) => beam.groupId === "group-a203-shell" || beam.groupId === "group-a204-studs");
  expect(shell.map((beam) => beam.id).sort()).toEqual(["a203-beam-1", "a203-beam-2", "a204-header-1"]);
  // The rolled beam S-636's steel joists hang from. It is not part of the campus steel.
  const joistBeam = level.filter((beam) => beam.id.startsWith("s636-"));
  expect(joistBeam.map((beam) => beam.id)).toEqual(["s636-b1"]);
  // G-962 uses a plain rectangular beam to show a hard duct clash, outside the steel count.
  const feedback = level.filter((beam) => beam.groupId === "group-g962-feedback-log");
  expect(feedback.map((beam) => beam.id)).toEqual(["g962-beam-b1"]);
  expect(feedback[0]).toMatchObject({ classId: "struct.beam", widthMm: 203, depthMm: 457 });
  const bay = level.filter((beam) => beam.id.startsWith("pc-"));
  expect(bay.map((beam) => beam.id).sort()).toEqual(["pc-dt-1", "pc-dt-2", "pc-it-1", "pc-it-2"]);
  const timber = level.filter((beam) => beam.id.startsWith("s508-"));
  expect(timber.map((beam) => beam.id).sort()).toEqual(["s508-beam-1", "s508-beam-2", "s508-beam-3", "s508-beam-4"]);
  const eave = level.filter((beam) => beam.groupId === "group-s610-roof-framing");
  expect(eave.map((beam) => beam.id)).toEqual(["s610-eave-beam"]);
  expect(level.length - eave.length - envelopes.length - clearance.length - studyBeams.length - moved.length - stretched.length - connectivity.length - shell.length - plates.length - joistBeam.length - feedback.length).toBe(84);
  return { level, edge, eave, envelopes, plates, rafters, steelCount: 74 + studyBeams.length + joistBeam.length, stretched, moved, connectivity, shell, feedback, bay, timber, statedBay };
}
