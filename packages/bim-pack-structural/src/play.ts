import type { PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { ANCHOR_KEYS } from "./anchorage";
import { FOOTING_BUTTS_KEY } from "./footing-butt";
import { FOOTING_OUTLINE_KEY, FOOTING_STEPS_KEY } from "./footing-outline";
import { FND_THICKNESS_KEY } from "./foundation-types";
import { STRUCT_KEYS } from "./frame";
import { sectionWithoutSource } from "./sections-stated";
import { beamPocketValue, fixtureBackingValue, plateSpliceValue } from "./wood-framing/wall-framing-details";
import { headerOf, lumberOf, type OpeningOverride } from "./wood-framing/wall-framing-members";
import { FRAMING_KEYS as F, FRAMING_OPENINGS_KEYS, isWallFraming, openingOverrideValues, readFramingSettings, studPackValue, WALL_FRAMING_CLASS } from "./wood-framing/wall-framing-settings";

/** Only values needed to regenerate a framing set's solids. Never copy stored text, signatures or unverified ids. */
const framing: NonNullable<PlayValuesRow["forClass"]> = {
  classId: WALL_FRAMING_CLASS,
  keys: [F.wall, F.studSize, F.studSpacing, F.topPlates, F.bearing, F.headerSize, F.jacksPerSide, F.kingsPerSide, F.sillPlies, F.layoutFrom, F.packs, F.cornerDetail, F.teeDetail, F.ladderSpacing, F.splices, F.backing, F.pockets, F.saved, ...FRAMING_OPENINGS_KEYS],
  read(el, elements): Record<string, string | number> {
    if (!isWallFraming(el)) return {};
    const { wallId, settings: s, saved } = readFramingSettings(el);
    const wall = wallId && elements[wallId];
    if (!wall || wall.kind !== "wall" || wall.id !== wallId) return {};
    const out: Record<string, string | number> = { [F.wall]: wall.id };
    // Adjacent walls still use this depth when the members have been saved as parts.
    if (s.studSize) out[F.studSize] = s.studSize.label;
    if (saved) return { ...out, [F.saved]: "saved" };
    if (s.studSpacingMm !== null) out[F.studSpacing] = s.studSpacingMm;
    if (s.topPlates !== null) out[F.topPlates] = s.topPlates;
    if (s.bearing) out[F.bearing] = s.bearing;
    if (s.jacksPerSide !== null) out[F.jacksPerSide] = s.jacksPerSide;
    // A pack's own name can say what it carries: a guest's packs are numbered.
    const packs = studPackValue((s.packs ?? []).map((p, i) => ({ ...p, id: `P${i + 1}` })));
    if ("value" in packs && packs.value) out[F.packs] = packs.value;
    // The same for a pocket's beam and what a backing is for.
    const d = s.details ?? {};
    const details = {
      [F.splices]: plateSpliceValue(d.splices ?? null),
      [F.backing]: fixtureBackingValue((d.backing ?? []).filter((b) => lumberOf(b.size)).map((b, i) => ({ ...b, id: `B${i + 1}` }))),
      [F.pockets]: beamPocketValue((d.pockets ?? []).map((p, i) => ({ ...p, id: `K${i + 1}` }))),
    };
    for (const [key, r] of Object.entries(details)) if ("value" in r && r.value) out[key] = r.value;
    if (d.corner) out[F.cornerDetail] = d.corner;
    if (d.tee) out[F.teeDetail] = d.tee;
    if (d.ladderSpacingMm !== undefined) out[F.ladderSpacing] = d.ladderSpacingMm;
    out[F.kingsPerSide] = s.kingsPerSide;
    out[F.sillPlies] = s.sillPlies;
    out[F.layoutFrom] = s.layoutFrom;
    const header = s.headerSize && headerOf(s.headerSize);
    if (header) out[F.headerSize] = header.label;
    const overrides: Record<string, OpeningOverride> = {};
    for (const [id, o] of Object.entries(s.openings)) {
      const opening = elements[id];
      if (opening?.kind !== "opening" || opening.id !== id || opening.hostId !== wall.id) continue;
      // An unrecognised size still suppresses the wall's default header.
      overrides[id] = o.headerSize === undefined ? o : { ...o, headerSize: headerOf(o.headerSize)?.label ?? "?" };
    }
    for (const [key, value] of Object.entries(openingOverrideValues(overrides) ?? {})) if (value !== null) out[key] = value;
    return out;
  },
};

/** What the members, footings and base plates drawn here read. Loads, limits and results stay behind. */
export const STRUCTURAL_PLAY_VALUES: PlayValuesRow = {
  id: "structural.bodies",
  forClass: framing,
  read: (key, value) => (key === STRUCT_KEYS.sectionDefinition ? (typeof value === "string" ? sectionWithoutSource(value) : null) : value),
  keys: [
    STRUCT_KEYS.section, STRUCT_KEYS.sectionDefinition, STRUCT_KEYS.flangeWidth, STRUCT_KEYS.blockouts, STRUCT_KEYS.pedestalHeight, STRUCT_KEYS.pedestalShape,
    "struct.pile_length_mm", FOOTING_OUTLINE_KEY, FOOTING_STEPS_KEY, FOOTING_BUTTS_KEY, FND_THICKNESS_KEY,
    ANCHOR_KEYS.plateThickness, ANCHOR_KEYS.rodDiameter, ANCHOR_KEYS.rodLength, ANCHOR_KEYS.rodEmbedment, ANCHOR_KEYS.rods,
  ],
};
