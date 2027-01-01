// SPDX-License-Identifier: Apache-2.0
// S-601 models only rectangular envelopes. None of these nine members has a
// catalogue weight. A new warning elsewhere must still fail the Showcase checks.
const S601_WEIGHT_WARNINGS = ["IT-1", "IT-2", "DT-1", "DT-2", "E-1", "PC-1", "PC-2", "PC-3", "PC-4"].map(
  (mark) => `${mark}'s section "${mark.startsWith("PC-") ? "" : mark}" isn't in the catalogue, so its own weight isn't counted`,
).sort();

// S-506's own-section steel (#923): the angle and the two columns name no catalogue section, so the load path, which
// weighs a member by its catalogue section, can't weigh them. (Their takeoff measures them by their outline.)
const S506_WEIGHT_WARNINGS = [
  `SO-C1's section "" isn't in the catalogue, so its own weight isn't counted`,
  `SO-C2's section "" isn't in the catalogue, so its own weight isn't counted`,
  `SO-L1's section "L4X3X3/8" isn't in the catalogue, so its own weight isn't counted`,
];

/**
 * S-510's tubes name no catalogue section, so the load path, which weighs a member by its catalogue section, can't weigh
 * them: HSS self-weight is not counted yet. (Their takeoff measures them by their net outline.)
 */
const S510_WEIGHT_WARNINGS = [
  `HT-B1's section "HSS8X4X1/4" isn't in the catalogue, so its own weight isn't counted`,
  `HT-B2's section "8x4 bar" isn't in the catalogue, so its own weight isn't counted`,
  `HT-C1's section "" isn't in the catalogue, so its own weight isn't counted`,
  `HT-C2's section "" isn't in the catalogue, so its own weight isn't counted`,
];

/** S-508's timber frame (#1513) is the same: plain posts and beams with no catalogue section. */
const S508_WEIGHT_WARNINGS: readonly string[] = [
  ...[1, 2, 3, 4].map((n) => `TB-${n}'s section "TB-${n}" isn't in the catalogue, so its own weight isn't counted`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `TP-${n}'s section "" isn't in the catalogue, so its own weight isn't counted`),
];

/** S-535's sawn studs, plates and rafters are plain rectangles too. */
const S535_WEIGHT_WARNINGS: readonly string[] = [
  ...["PL-1", "PL-2", "PH-1", "PH-2", "R-1", "R-2"].map((mark) => `${mark}'s section "${mark}" isn't in the catalogue, so its own weight isn't counted`),
  ...["SL", "SH"].flatMap((wall) => [1, 2, 3, 4].map((n) => `${wall}-${n}'s section "" isn't in the catalogue, so its own weight isn't counted`)),
];

/** S-520's four plain concrete columns (anchored footings) carry no catalogue section either. */
const S520_WEIGHT_WARNINGS: readonly string[] = [1, 2, 3, 4].map((n) => `X-C${n}'s section "" isn't in the catalogue, so its own weight isn't counted`);

/** S-522 uses three plain rectangular beams to demonstrate grip edits, with no catalogue weight. */
const S522_WEIGHT_WARNINGS = ["EN-G1", "EN-J1", "EN-J2"].map(
  (mark) => `${mark}'s section "Beam" isn't in the catalogue, so its own weight isn't counted`,
);

/** S-529's HSS8X8X1/2 column: the steel catalogue lists wide flanges only, so the tube's own weight isn't counted. */
const S529_WEIGHT_WARNINGS = [`C529's section "HSS8X8X1/2" isn't in the catalogue, so its own weight isn't counted`];

/** S-532 copies plain rectangular sections. Neither bay has a catalogue self-weight. */
const S532_WEIGHT_WARNINGS = [
  ...[1, 2].map((n) => `MV-G${n}'s section "Beam" isn't in the catalogue, so its own weight isn't counted`),
  ...[1, 2, 3, 4].map((n) => `MV-C${n}'s section "" isn't in the catalogue, so its own weight isn't counted`),
];


// S-522 intentionally ends both joists at the girder without specifying
// support. Neither the crossing nor the editing demonstration transfers load.
const S522_SUPPORT_WARNINGS = ["EN-J1", "EN-J2"].map(
  (mark) => `${mark}'s end meets EN-G1, but a crossing alone is not support. Set struct.end_support to the girder id only if the connection is confirmed.`,
);

/** S-602's conceptual steel states no catalogue section, on purpose. */
const S602_WEIGHT_WARNINGS = [
  ...["SG-1", "SG-2", "SB-1", "SB-2", "SB-3", "GT-1"].map((mark) => `${mark}'s section "${mark}" isn't in the catalogue, so its own weight isn't counted`),
  ...["SC-1", "SC-2", "SC-3", "SC-4"].map((mark) => `${mark}'s section "" isn't in the catalogue, so its own weight isn't counted`),
];

/** A-203's two rectangular beams and their four posts: the check there reads only their shape. */
const A203_WEIGHT_WARNINGS = [
  ...[1, 2].map((n) => `B-${n}'s section "Beam" isn't in the catalogue, so its own weight isn't counted`),
  ...[1, 2, 3, 4].map((n) => `P-${n}'s section "" isn't in the catalogue, so its own weight isn't counted`),
];

/** A-204's header and post inside its stud wall: the check there reads only their shape. */
const A204_WEIGHT_WARNINGS = [
  "HDR-1's section \"Beam\" isn't in the catalogue, so its own weight isn't counted",
  "BUP-1's section \"\" isn't in the catalogue, so its own weight isn't counted",
];

/** S-629's three wood posts state a size, not a catalogue section. */
export const S629_WEIGHT_WARNINGS: readonly string[] = ["inner", "porch", "porch-east"].map((p) => `s617-p-${p}'s section "" isn't in the catalogue, so its own weight isn't counted`);
/** A-1120's warehouse columns, as the warehouse starter draws them: a size from the rule table, no catalogue section. */
const A1120_WEIGHT_WARNINGS = [2, 3, 4].map((n) => `a1120-column-b${n}'s section "" isn't in the catalogue, so its own weight isn't counted`);

/** Every reported problem, so missing warnings and unexpected ones both fail. */
/** S-605's B3 sits under a deck with no use, to show "Live incomplete" in the beam schedule. */
const S605_LIVE_WARNINGS = ["D-2 has no use, so it carries no live load"];

/** These floors and decks state no self-weight. S-552 B and C describe the deck, but supply no dead load. */
const FLOOR_WEIGHT_WARNINGS = ["slab-l2-main", "slab-l2-terrace", "deck-roof-east", "deck-roof-west", "D-1", "D-2", "S552 B", "S552 C"].map((name) => `${name} has no stated self-weight, so its own weight isn't counted`);

/** G-962's plain 8 x 18 in. beam B-1 (showcase-finding-trace.ts): a hard clash with the duct, no catalogue section. */
export const G962_WEIGHT_WARNINGS: readonly string[] = ["B-1's section \"Beam\" isn't in the catalogue, so its own weight isn't counted"];

/** G-465's plain 8 x 18 in. beam B-1 over a round duct (showcase-round-clearance.ts), no catalogue section. */
export const G464_WEIGHT_WARNINGS: readonly string[] = ["B-1's section \"Beam\" isn't in the catalogue, so its own weight isn't counted"];

/** S-605 models no wall or beam under these deck edges. */
const S605_EDGE_WARNINGS = [["D-1", "10'-0\"", "B1"], ["D-1", "10'-0\"", "B2"], ["D-2", "4'-0 1/16\"", "B3"], ["D-2", "4'-0\"", "B3"]].map(([deck, past, beam]) =>
  `${deck} runs ${past} past ${beam} with no beam under that edge, so ${beam} is given all of that part's load. If a wall or another support holds the edge, ${beam}'s real load is less.`);

export const SHOWCASE_LOAD_PATH_WARNINGS: readonly string[] = [
  ...S605_EDGE_WARNINGS, // S-552's slabs are there to be labeled. None says what it is used for.
  "S552 B has no use, so it carries no live load", "S552 C has no use, so it carries no live load",
  ...S602_WEIGHT_WARNINGS, ...S601_WEIGHT_WARNINGS, ...S506_WEIGHT_WARNINGS, ...S510_WEIGHT_WARNINGS, ...S508_WEIGHT_WARNINGS, ...S535_WEIGHT_WARNINGS,
  ...S520_WEIGHT_WARNINGS, ...S522_WEIGHT_WARNINGS, ...S522_SUPPORT_WARNINGS, ...S529_WEIGHT_WARNINGS, ...S532_WEIGHT_WARNINGS,
  ...A203_WEIGHT_WARNINGS, ...A204_WEIGHT_WARNINGS, ...A1120_WEIGHT_WARNINGS, ...S605_LIVE_WARNINGS, ...S629_WEIGHT_WARNINGS, ...G962_WEIGHT_WARNINGS,
  ...G464_WEIGHT_WARNINGS, ...FLOOR_WEIGHT_WARNINGS,
  // S-610 models timber dimensions, with no catalogue unit weight for these sections.
  `s610-eave-beam's section "Beam" isn't in the catalogue, so its own weight isn't counted`,
  `s610-eave-west's section "" isn't in the catalogue, so its own weight isn't counted`,
  `s610-eave-east's section "" isn't in the catalogue, so its own weight isn't counted`,
  // The A-1177 layout obstacle states the column envelope only.
  "a1177-column's section \"\" isn't in the catalogue, so its own weight isn't counted",
].sort();
