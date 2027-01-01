// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import {
  CFS_WALL_CATEGORY, CFS_WALL_CLASS, cfsBearingSchema, cfsBracingSchema, checkCfsBearing, checkCfsBracing, type CfsBearingInput, type CfsBearingResult, type CfsBracingInput, type CfsBracingResult, cfsConnectorSchema, cfsWallCutList, checkCfsConnector, type CfsConnectorInput, type CfsConnectorResult, cfsMemberSchema, cfsScrewSchema, cfsSelectSchema, cfsTakeoff, cfsWallFramingIndex, cfsWallOf, cfsWallValues, checkCfsMember, checkCfsScrews, isCfsWall, otherWallMaterial, readCfsWallSettings, selectCfsSection,
  cfsProductSchema, cfsSectionProperties, cfsSectionSchema, comparePublished, type CfsPublishedRow, type CfsSectionInput, type CfsSectionResult,
  CFS_ROLL_FORMERS, sectionFor, type CfsProduct, cfsFasteners, cfsGenericSections, cfsPrescriptiveSchema, cfsPunchouts, cfsStrapWallSchema, cfsWallOptions, checkCfsPrescriptive, checkCfsStrapWall, rollFormerRecord,
  cfsBuiltUpColumnSchema, cfsHeaderSchema, cfsShearWallSchema, cfsSpansSchema, cfsTrackSchema, cfsUpliftSchema, checkBuiltUpColumn, checkCfsHeader, checkCfsShearWall, checkCfsSpans, checkCfsTrack, checkCfsUplift,
  type CfsBuiltUpColumn, type CfsBuiltUpColumnInput, type CfsHeader, type CfsHeaderInput, type CfsPanel, type CfsShearWallInput, type CfsShearWallResult, type CfsSpansInput, type CfsSpansResult, type CfsTrackInput, type CfsTrackResult, type CfsUplift, type CfsUpliftInput,
  type CfsFastenerRow, type CfsOpenItem, type CfsPrescriptive, type CfsPrescriptiveInput, type CfsPunchoutPreset, type CfsRollFormer, type CfsRollFormerRow, type CfsScrewResult, type CfsStrapWallInput, type CfsStrapWallResult, type CfsWallOption, type CfsWallOptionInput,
  type CfsCandidate, type CfsCheck, type CfsMemberInput, type CfsScrewInput, type CfsSelectInput, type CfsServicePassage, type CfsWallRead, type CfsWallSettingsInput,
} from "@permitzip/bim-pack-structural";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * structural.steelWall / steelWallOf / steelWalls / steelWallOptions /
 * acceptSteelWall / steelSection / steelProductCheck / steelMember / steelSections / steelScrews / steelStrapWall /
 * steelSpans / steelBuiltUpColumn / steelHeader / steelTrack / steelUplift / steelConnector / steelBracing / steelBearing /
 * steelShearWall / steelPrescriptive / steelProfiles / steelRollFormers / steelPunchouts:
 * cold-formed steel framing.
 *
 * A set frames one wall with the sections, spacing and classification the
 * engineer states. Its members and checks are worked out on every read. Nothing
 * chooses a section or records an acceptance except the script that says so.
 */

type CfsProductInput = NonNullable<CfsWallSettingsInput["products"]>[number];

export interface SteelWallSpec extends CfsWallSettingsInput {
  /** Change this set; leave out to create one. */
  readonly id?: string;
}

export interface SteelWallInfo {
  readonly id: string;
  readonly wallId: string | null;
  /** The wall could be framed. Says nothing of its strength: read engineering for that. */
  readonly complete: boolean;
  /** The recorded editions it was worked out under. Null where none is usable, or none is needed. */
  readonly editions: { readonly s100: string | null; readonly s240: string | null; readonly s400: string | null };
  /** none: no loads stated. open: something is unchecked or unsettled. over: a member fails. complete: every member and item is settled. */
  readonly engineering: "none" | "open" | "over" | "complete";
  /** With design.takedown: what the gravity path brings, and where from. */
  readonly fromPath: CfsWallRead["demand"];
  readonly members: readonly { readonly key: string; readonly id: string; readonly role: string; readonly designation: string; readonly lengthMm: number; readonly openingId: string | null; /** The check row or separate item that speaks for it. */ readonly by: string; readonly punchoutsMm?: readonly number[] }[];
  readonly cutList: readonly { readonly designation: string; readonly role: string; readonly lengthMm: number; readonly count: number }[];
  readonly takeoff: readonly { readonly designation: string; readonly pieces: number; readonly lengthMm: number; readonly weightLb: number | null }[];
  readonly bracedMm: number;
  readonly code: string;
  readonly design: readonly { readonly target: string; readonly designation: string; readonly status: "ok" | "over" | "not_checked"; readonly worst: number | null; readonly why: string; readonly unbracedMm: number | null; readonly checks: readonly CfsCheck[] }[];
  /** What the member checks can't settle, and where each is settled. */
  readonly separate: readonly CfsOpenItem[];
  /** The bracing panels stated in systems, with their load and result. */
  readonly panels: readonly CfsPanel[];
  /** What an acceptance now would leave open. */
  readonly unresolved: readonly string[];
  /** The recorded acceptance, and its reason for going ahead with something open. */
  readonly acceptance: { readonly state: "current" | "stale"; readonly despite: string | null } | null;
  readonly screws: readonly CfsFastenerRow[];
  readonly strapBlocks: number;
  readonly choice: "none" | "current" | "stale";
  readonly passages: readonly CfsServicePassage[];
  readonly rolling: readonly { readonly designation: string; readonly answer: "can" | "cannot" | "unverified" | "unknown"; readonly reasons: readonly string[] }[];
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string }[];
}

const SPEC = knownOptionKeys<SteelWallSpec>({ wallId: true, layout: true, design: true, products: true, rollFormer: true, fasteners: true, systems: true, id: true });
const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };

function setElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isCfsWall(el) ? el : fail(call, `there is no steel wall framing set ${id}. Read components in the script's reads.`);
}

function info(ctx: ScriptContext, call: string, el: BimElement): SteelWallInfo {
  const r = cfsWallOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail(call, `${el.id} is not a steel wall framing set.`);
  const screws = cfsFasteners(r);
  const by = new Map(r.coverage.map((c) => [c.key, c.where]));
  return {
    engineering: r.engineering, separate: r.items, panels: r.panels, unresolved: r.unresolved, fromPath: r.demand, screws: screws.rows, strapBlocks: screws.strapBlocks,
    acceptance: r.choice === "none" ? null : { state: r.choice, despite: r.despite },
    id: r.id, wallId: r.wallId, complete: r.complete, bracedMm: r.bracedMm, choice: r.choice, passages: r.passages,
    members: r.members.map((m) => ({ key: m.key, id: m.id, role: m.role, designation: m.designation, lengthMm: m.lengthMm, openingId: m.openingId ?? null, by: by.get(m.key) ?? "", ...(m.punchoutsMm ? { punchoutsMm: m.punchoutsMm } : {}) })),
    cutList: cfsWallCutList(r), takeoff: cfsTakeoff(r), code: r.code.ok ? `AISI S100-${r.code.record.edition}` : r.code.reason, editions: r.editions,
    design: r.design.map((d) => ({ target: d.target, designation: d.designation, status: d.status, worst: d.checks.reduce<number | null>((w, c) => (c.ratio === null ? w : Math.max(w ?? 0, c.ratio)), null), why: d.why, unbracedMm: d.unbracedMm, checks: d.checks })),
    rolling: r.rolling.map((x) => ({ designation: x.designation, ...x.rolling })),
    findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message })),
  };
}

/** Check typed input the way the calc does, and say which value is wrong. */
function parsed<T>(call: string, r: { success: true; data: T } | { success: false; error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } }): T {
  if (r.success) return r.data;
  const i = r.error.issues[0];
  return fail(call, i ? `${i.path.map(String).join(".") || "input"}: ${i.message}` : "the input can't be read.");
}

export const steelFraming = {
  /** Frame a straight wall in cold-formed steel, or rewrite a set by its id. Returns the set's id. */
  steelWall(ctx: ScriptContext, spec: SteelWallSpec): string {
    const call = "structural.steelWall";
    assertKnownOptions(spec, SPEC, call);
    const elements = elementsOf(ctx);
    const wall = elements[spec.wallId];
    if (wall?.kind !== "wall") return fail(call, `${spec.wallId} is not a wall.`);
    const existing = cfsWallFramingIndex(elements).get(wall.id)?.setIds[0];
    if (existing && spec.id !== undefined && spec.id !== existing) fail(call, `wall ${wall.id} is already framed by ${existing}. Change that set (leave id out), or delete it first.`);
    const other = otherWallMaterial(elements, wall.id, "steel");
    if (other) fail(call, `${other.words}.`);
    const had = elements[spec.id ?? existing ?? ""];
    if (had && !isCfsWall(had)) fail(call, `${had.id} is a ${had.kind}, not a steel wall framing set.`);
    // An earlier acceptance stays with the set, so new loads or sizes make it stale instead of dropping it.
    // Only structural.acceptSteelWall records one.
    const { acceptedFor, acceptedDespite } = (had ? readCfsWallSettings(had).settings.design : null) ?? {};
    const { id: _id, ...given } = spec;
    const encoded = cfsWallValues(given.design ? { ...given, design: { ...given.design, acceptedFor, acceptedDespite } } : given);
    if ("refused" in encoded) return fail(call, encoded.refused);
    if (had) {
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const id = spec.id ?? ctx.id("steel-framing");
    const levelId = wall.placement?.kind === "line" ? wall.placement.levelId : (wall as { readonly levelId?: string }).levelId;
    if (!levelId) return fail(call, `wall ${wall.id} has no level.`);
    ctx.edit({
      type: "create_element", elementId: id, levelId, kind: "component", category: CFS_WALL_CATEGORY, classId: CFS_WALL_CLASS,
      placement: { kind: "point", position: { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 }, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 },
      values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },

  /** Read a set as the model is now: members, cut list, takeoff, checks, clear punchout heights and findings. */
  steelWallOf(ctx: ScriptContext, id: string): SteelWallInfo {
    const call = "structural.steelWallOf";
    return info(ctx, call, setElement(ctx, call, id));
  },

  /** Every steel wall framing set in the model. */
  steelWalls(ctx: ScriptContext): SteelWallInfo[] {
    return Object.values(elementsOf(ctx)).filter(isCfsWall).sort((a, b) => (a.id < b.id ? -1 : 1)).map((el) => info(ctx, "structural.steelWalls", el));
  },

  /**
   * Try other studs, tracks, headers, jacks, kings, spacings or products on a wall: each framed and checked in full, the
   * lightest that fits first, with why the others don't. It changes nothing.
   */
  steelWallOptions(ctx: ScriptContext, id: string, options: readonly CfsWallOptionInput[], limits: { readonly verifiedOnly?: boolean; readonly rollFormer?: CfsRollFormer } = {}): readonly CfsWallOption[] {
    const call = "structural.steelWallOptions";
    assertKnownOptions(limits, knownOptionKeys<typeof limits>({ verifiedOnly: true, rollFormer: true }), call);
    const r = cfsWallOptions(elementsOf(ctx), setElement(ctx, call, id), options, limits, unitsOf(ctx));
    return "refused" in r ? fail(call, r.refused) : (r as readonly CfsWallOption[]);
  },

  /**
   * Record that the sizes are accepted for the loads, products and geometry as they are now. Refused while the framing
   * is incomplete, a member is over or unchecked, or something the checks don't cover has no stated answer. `despite`
   * accepts it anyway: the reason is kept and printed with what was open.
   */
  acceptSteelWall(ctx: ScriptContext, id: string, options?: { readonly despite?: string }): void {
    const call = "structural.acceptSteelWall";
    if (options) assertKnownOptions(options, knownOptionKeys<NonNullable<typeof options>>({ despite: true }), call);
    const el = setElement(ctx, call, id);
    const r = cfsWallOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail(call, `${id} can't be read.`);
    const { settings, problems } = readCfsWallSettings(el);
    if (problems.length) fail(call, `${id} can't be read: ${problems.join("; ")}.`);
    if (!settings.wallId || !settings.layout || !settings.design) return fail(call, `${id} states no loads.`);
    if (!r.members.length) return fail(call, `${id} frames nothing: ${r.findings.find((f) => f.severity === "error")?.message ?? "see its findings"}`);
    const despite = options?.despite?.trim();
    if (r.unresolved.length && !(despite && despite.length > 9)) {
      const more = r.unresolved.length > 4 ? ` And ${r.unresolved.length - 4} more.` : "";
      fail(call, `${r.unresolved.length} open: ${r.unresolved.slice(0, 4).join(" | ")}.${more} Settle them (systems works most of these out from the wall; design.separately names where something is worked out instead), or give despite with the engineer's reason.`);
    }
    const encoded = cfsWallValues({
      wallId: settings.wallId, layout: settings.layout, design: { ...settings.design, acceptedFor: r.digest, acceptedDespite: r.unresolved.length ? despite : undefined }, products: settings.products,
      ...(settings.rollFormer ? { rollFormer: settings.rollFormer } : {}), ...(settings.fasteners ? { fasteners: settings.fasteners } : {}), ...(settings.systems ? { systems: settings.systems } : {}),
    });
    if ("refused" in encoded) return fail(call, encoded.refused);
    ctx.edit({ type: "set_element_values", elementIds: [el.id], values: encoded.values });
  },

  /** Gross properties of one bent section, with true bends, and its outline for drawing. As calc struct.cfs_section. */
  steelSection(input: CfsSectionInput): CfsSectionResult {
    const call = "structural.steelSection";
    const r = cfsSectionProperties(parsed(call, cfsSectionSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** What a product's maker prints for it beside what its stated sizes give. Empty where the record states no printed property. */
  steelProductCheck(product: CfsProductInput): readonly CfsPublishedRow[] {
    return comparePublished(parsed("structural.steelProductCheck", cfsProductSchema.safeParse(product)));
  },

  /** Check one lipped C-section to AISI S100-16, as calc struct.cfs_member does. */
  steelMember(input: CfsMemberInput): { readonly designation: string; readonly passes: boolean; readonly complete: boolean; readonly worst: number | null; readonly checks: readonly CfsCheck[]; readonly external: readonly string[] } {
    const call = "structural.steelMember";
    const r = checkCfsMember(parsed(call, cfsMemberSchema.safeParse(input)));
    if ("refused" in r) return fail(call, r.refused);
    return { designation: r.shape.designation, passes: r.passes, complete: r.complete, worst: r.worst, checks: r.checks, external: r.external };
  },

  /** Try stated sections on one member: lightest that fits first, and why the others don't. It chooses none. */
  steelSections(input: CfsSelectInput): readonly CfsCandidate[] {
    return selectCfsSection(parsed("structural.steelSections", cfsSelectSchema.safeParse(input)));
  },

  /**
   * A screwed joint by AISI S100-16 J4, with the screw's own strength as its maker states it. The result is the shear
   * check; `joint` holds every check the joint needs (tension, both together, spacing, edge) and `complete` says
   * whether they were all made. Shear alone is not a joint.
   */
  steelScrews(input: CfsScrewInput): CfsScrewResult {
    return checkCfsScrews(parsed("structural.steelScrews", cfsScrewSchema.safeParse(input)));
  },

  /** One story of a wall braced by flat tension straps, as calc struct.cfs_strap_wall does. */
  steelStrapWall(input: CfsStrapWallInput): CfsStrapWallResult {
    const call = "structural.steelStrapWall";
    const r = checkCfsStrapWall(parsed(call, cfsStrapWallSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** A joist, girt or stud over several supports or past one, as calc struct.cfs_spans does. */
  steelSpans(input: CfsSpansInput): CfsSpansResult {
    const call = "structural.steelSpans";
    const r = checkCfsSpans(parsed(call, cfsSpansSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** Two studs back to back as a column, as calc struct.cfs_built_up_column does. */
  steelBuiltUpColumn(input: CfsBuiltUpColumnInput): CfsBuiltUpColumn {
    const call = "structural.steelBuiltUpColumn";
    const r = checkBuiltUpColumn(parsed(call, cfsBuiltUpColumnSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** A box or back-to-back header, as calc struct.cfs_header does. */
  steelHeader(input: CfsHeaderInput): CfsHeader {
    const call = "structural.steelHeader";
    const r = checkCfsHeader(parsed(call, cfsHeaderSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** A track in bending between studs, between anchors or across an opening, as calc struct.cfs_track does. */
  steelTrack(input: CfsTrackInput): CfsTrackResult {
    const call = "structural.steelTrack";
    const r = checkCfsTrack(parsed(call, cfsTrackSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** Uplift through one stud, its screws and the track to an anchor or hold-down, as calc struct.cfs_uplift does. */
  steelUplift(input: CfsUpliftInput): CfsUplift {
    const call = "structural.steelUplift";
    const r = checkCfsUplift(parsed(call, cfsUpliftSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** One clip, hanger, strap, bridging connector, hold-down or anchor by its document's strengths and limits, as calc struct.cfs_connector does. */
  steelConnector(input: CfsConnectorInput): CfsConnectorResult {
    const call = "structural.steelConnector";
    const r = checkCfsConnector(parsed(call, cfsConnectorSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** What each brace along a member has to hold, against what it is built to hold, as calc struct.cfs_bracing does. */
  steelBracing(input: CfsBracingInput): CfsBracingResult {
    const call = "structural.steelBracing";
    const r = checkCfsBracing(parsed(call, cfsBracingSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** A member's web at one bearing, bare or with a stiffener, as calc struct.cfs_bearing does. */
  steelBearing(input: CfsBearingInput): CfsBearingResult {
    const call = "structural.steelBearing";
    const r = checkCfsBearing(parsed(call, cfsBearingSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** One story of a sheathed Type I or Type II shear wall, as calc struct.cfs_shear_wall does. */
  steelShearWall(input: CfsShearWallInput): CfsShearWallResult {
    const call = "structural.steelShearWall";
    const r = checkCfsShearWall(parsed(call, cfsShearWallSchema.safeParse(input)));
    return "refused" in r ? fail(call, r.refused) : r;
  },

  /** Whether a building is inside AISI S230-19's limits for prescriptive framing, as calc struct.cfs_prescriptive does. */
  steelPrescriptive(input: CfsPrescriptiveInput): CfsPrescriptive {
    return checkCfsPrescriptive(parsed("structural.steelPrescriptive", cfsPrescriptiveSchema.safeParse(input)));
  },

  /** The trade's common sections with dimensions, where each dimension comes from, and gross properties. Not a statement that anyone stocks them. */
  steelProfiles(): readonly SteelProfile[] {
    return cfsGenericSections().map(({ shape, gross, customaryFyKsi }) => ({
      designation: shape.designation, kind: shape.kind, depthIn: shape.depthIn, flangeIn: shape.flangeIn, lipIn: shape.lipIn, thicknessIn: shape.thicknessIn, radiusIn: shape.radiusIn, basis: shape.basis,
      areaIn2: gross.areaIn2, ixIn4: gross.ixIn4, iyIn4: gross.iyIn4, weightLbPerFt: gross.weightLbPerFt, customaryFyKsi,
    }));
  },

  /** Published figures for some makers' roll formers, every one unverified, with the record steelWall takes as rollFormer. */
  steelRollFormers(): readonly (CfsRollFormerRow & { readonly record: CfsRollFormer | null })[] {
    return CFS_ROLL_FORMERS.map((r) => ({ ...r, record: rollFormerRecord(r.id) }));
  },

  /** A common punchout pattern for a stud, for layout.punchouts, by the web of the product selected for it if there is one. Compare it with the maker's sheet. */
  steelPunchouts(preset: CfsPunchoutPreset, stud: string, products: NonNullable<SteelWallSpec["products"]> = []): NonNullable<SteelWallSpec["layout"]["punchouts"]> {
    const r = cfsPunchouts(preset, sectionFor(products as readonly CfsProduct[], stud));
    return "refused" in r ? fail("structural.steelPunchouts", r.refused) : r;
  },
};

export interface SteelProfile {
  readonly designation: string; readonly kind: string; readonly depthIn: number; readonly flangeIn: number; readonly lipIn: number; readonly thicknessIn: number; readonly radiusIn: number;
  readonly basis: Readonly<Record<string, string>>; readonly areaIn2: number; readonly ixIn4: number; readonly iyIn4: number; readonly weightLbPerFt: number; readonly customaryFyKsi: number;
}
