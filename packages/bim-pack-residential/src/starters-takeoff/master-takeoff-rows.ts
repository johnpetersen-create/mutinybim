// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, lengthText, organizationOf, phaseDemolishedOf, recordsOfKinds, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import type { DeckTakeoffResult } from "../decks";
import type { RemodelScopeReport } from "../energy-remodel";
import type { EnvelopeTakeoff } from "../envelope";
import { ARCH_ROOF_KIND } from "../ids";
import { interiorIndexOf, type computeModelInteriorTakeoff } from "../interiors";
import type { RoofingAndFoundationTakeoff } from "../roofing-foundation";
import { FT_MM, MM2_PER_FT2, round2 } from "../shared";

export type MasterTakeoffScopeKind = "new" | "demo" | "tie_in";

export interface MasterTakeoffRow {
  readonly assemblyKey: string;
  readonly scopeKind: MasterTakeoffScopeKind;
  readonly trade: string;
  readonly item: string;
  readonly netQty: number;
  readonly orderQty: number;
  readonly unit: string;
  readonly elementIds: readonly string[];
  readonly basis: string;
}

export type InteriorTakeoffResult = ReturnType<typeof computeModelInteriorTakeoff>;

const roundInt = (n: number): number => Math.round(n);
const uniqSorted = (ids: readonly string[]): readonly string[] => [...new Set(ids)].sort((a, b) => a.localeCompare(b));

export type PushMasterRow = (
  assemblyKey: string,
  scopeKind: MasterTakeoffScopeKind,
  trade: string,
  item: string,
  netQty: number,
  orderQty: number,
  unit: string,
  elementIds: readonly string[],
  basis: string,
) => void;

export function makeRowPusher(rows: MasterTakeoffRow[]): PushMasterRow {
  return (assemblyKey, scopeKind, trade, item, netQty, orderQty, unit, elementIds, basis) => {
    if (netQty <= 0 && orderQty <= 0) return;
    rows.push({ assemblyKey, scopeKind, trade, item, netQty, orderQty, unit, elementIds: uniqSorted(elementIds), basis });
  };
}

export function appendEnvelopeRows(envelope: EnvelopeTakeoff, push: PushMasterRow): void {
  const lapIds = envelope.walls.filter((w) => w.lapSiding).map((w) => w.wallId);
  const bbIds = envelope.walls.filter((w) => w.boardAndBatten).map((w) => w.wallId);
  const panelIds = envelope.walls.filter((w) => w.panelSiding).map((w) => w.wallId);
  const allWallIds = envelope.walls.map((w) => w.wallId);
  const roofIds = envelope.roofs.map((r) => r.roofId);

  push("envelope:lap_siding", "new", "envelope", "Lap siding planks (cut-stock planned)", roundInt(envelope.totals.lapPlankCount), roundInt(envelope.totals.orderLapPlankCount), "ea", lapIds, "Cut-stock planned lap siding planks from live wall faces minus openings.");
  push("envelope:board_and_batten_boards", "new", "envelope", "Board-and-batten vertical boards", roundInt(envelope.totals.boardStickCount), roundInt(envelope.totals.orderBoardStickCount), "ea", bbIds, "Cut-stock planned board-and-batten board sticks.");
  push("envelope:board_and_batten_battens", "new", "envelope", "Board-and-batten vertical battens", roundInt(envelope.totals.battenStickCount), roundInt(envelope.totals.orderBattenStickCount), "ea", bbIds, "Cut-stock planned batten sticks.");
  push("envelope:panel_siding", "new", "envelope", "Panel siding sheets", roundInt(envelope.totals.panelCount), roundInt(envelope.totals.orderPanelCount), "ea", panelIds, "Sheet count from live wall panels minus openings.");

  for (const grp of envelope.wrbRollGroups) {
    const wrbWalls = envelope.walls
      .filter((w) => w.wrb && w.wrb.rollWidthMm === grp.rollWidthMm && w.wrb.rollLengthMm === grp.rollLengthMm)
      .map((w) => w.wallId);
    push(
      `envelope:wrb_rolls:${grp.rollWidthMm}x${grp.rollLengthMm}`,
      "new",
      "envelope",
      `WRB membrane rolls (${round2(grp.rollWidthMm / FT_MM)} ft × ${round2(grp.rollLengthMm / FT_MM)} ft)`,
      roundInt(grp.rollCount),
      roundInt(grp.orderRollCount),
      "ea",
      wrbWalls,
      "Consolidated roll count sharing offcuts across walls of the same roll size.",
    );
  }
  push(
    "envelope:flashing_tape",
    "new",
    "envelope",
    "Opening WRB flashing tape perimeter",
    round2(envelope.totals.wrbFlashingTapeMm / FT_MM),
    round2(envelope.totals.wrbFlashingTapeMm / FT_MM),
    "lf",
    envelope.walls.filter((w) => (w.wrb?.flashingTape.perimeterMm ?? 0) > 0).map((w) => w.wallId),
    "Rough-opening flashing tape tracked separately from housewrap rolls.",
  );
  for (const grp of envelope.casingStockGroups) {
    const opIds = envelope.openings
      .filter((o) => o.casingStockLengthMm !== null && `${o.casingWidthMm}|${o.casingStockLengthMm}|${o.kerfMm}` === grp.profileKey)
      .map((o) => o.openingId);
    push(`envelope:casing:${grp.profileKey}`, "new", "envelope", `Exterior opening ${grp.profileLabel} sticks`, roundInt(grp.stickCount), roundInt(grp.orderStickCount), "ea", opIds, `Cut-stock planned exterior casing sticks (${round2(grp.stockLengthMm / FT_MM)} ft stock).`);
  }
  push(
    "envelope:head_flashing",
    "new",
    "envelope",
    "Exterior opening head flashing / drip cap",
    round2(envelope.totals.headFlashingLengthMm / FT_MM),
    round2(envelope.totals.headFlashingLengthMm / FT_MM),
    "lf",
    envelope.openings.filter((o) => o.headFlashingLengthMm > 0).map((o) => o.openingId),
    "Sum of head flashing lengths across cased openings not marked unflashed.",
  );
  for (const grp of envelope.cornerBoards.stockGroups) {
    push(
      `envelope:corner_boards:${grp.profileKey}`,
      "new",
      "envelope",
      `Exterior ${grp.profileLabel} sticks`,
      roundInt(grp.stickCount),
      roundInt(grp.orderStickCount),
      "ea",
      allWallIds,
      `Outside corners only (${envelope.cornerBoards.cornerCount} outside, ${envelope.cornerBoards.insideCornerCount} inside excluded).`,
    );
  }
  const fasciaLf = round2(envelope.totals.fasciaLengthMm / FT_MM);
  const friezeLf = round2(envelope.totals.friezeLengthMm / FT_MM);
  const soffitFt2 = round2(envelope.totals.soffitAreaMm2 / MM2_PER_FT2);
  push("envelope:roof_fascia", "new", "envelope", "Roof fascia trim", fasciaLf, fasciaLf, "lf", roofIds, "Roof eave and rake fascia edge length.");
  push("envelope:roof_frieze", "new", "envelope", "Roof frieze board trim", friezeLf, friezeLf, "lf", roofIds, "Roof frieze board edge length beneath soffit.");
  push("envelope:roof_soffit", "new", "envelope", "Roof soffit area", soffitFt2, soffitFt2, "ft2", roofIds, "Soffit area along sloped-face overhang edges.");
}

export function appendRoofingFoundationRows(rf: RoofingAndFoundationTakeoff, units: UnitSystem, push: PushMasterRow): void {
  const roofIds = rf.roofs.map((r) => r.roofId);
  const shingleRoofs = rf.roofs.filter((r) => r.shingleBundles !== null);
  const metalRoofs = rf.roofs.filter((r) => r.standingSeamPanelCount !== null);
  const membraneRoofs = rf.roofs.filter((r) => r.roofingKind === "membrane");

  const shingleBundles = roundInt(shingleRoofs.reduce((s, r) => s + (r.shingleBundles ?? 0), 0));
  const metalPanels = roundInt(metalRoofs.reduce((s, r) => s + (r.standingSeamPanelCount ?? 0), 0));
  const starterLf = round2(rf.roofs.reduce((s, r) => s + r.starterStripLf, 0));
  const ridgeCapLf = round2(rf.roofs.reduce((s, r) => s + r.ridgeHipCapLf, 0));
  const ridgeVentLf = round2(rf.roofs.reduce((s, r) => s + r.ridgeVentLf, 0));
  const ulRolls = roundInt(rf.roofs.reduce((s, r) => s + r.underlayment.rollCount, 0));
  const ulOrderRolls = roundInt(rf.roofs.reduce((s, r) => s + r.underlayment.orderRollCount, 0));
  const iwRolls = roundInt(rf.roofs.reduce((s, r) => s + r.iceAndWater.rollCount, 0));
  const dripSticks = roundInt(rf.roofs.reduce((s, r) => s + r.dripEdge.totalSticks, 0));
  const valleySticks = roundInt(rf.roofs.reduce((s, r) => s + r.valleyFlashingSticks, 0));
  const skylightKits = roundInt(rf.roofs.reduce((s, r) => s + r.skylightFlashingKits, 0));

  push("roofing:shingle_bundles", "new", "roofing", "Architectural shingle bundles", shingleBundles, shingleBundles, "ea", shingleRoofs.map((r) => r.roofId), "Order bundles from net sloped roof squares with waste allowance.");
  push("roofing:standing_seam_panels", "new", "roofing", "Standing-seam metal roof panels", metalPanels, metalPanels, "ea", metalRoofs.map((r) => r.roofId), "Panel count by eave width divided by panel coverage width.");
  push("roofing:membrane_squares", "new", "roofing", "Low-slope membrane roofing squares", round2(membraneRoofs.reduce((s, r) => s + r.squares, 0)), round2(membraneRoofs.reduce((s, r) => s + r.orderSquares, 0)), "sq", membraneRoofs.map((r) => r.roofId), "Net and waste-adjusted squares (100 ft²/sq) for membrane roofs.");
  push("roofing:starter_strip", "new", "roofing", "Roof starter strip", starterLf, starterLf, "lf", roofIds, "Eave plus rake edge lengths from roof planar facets.");
  push("roofing:ridge_hip_cap", "new", "roofing", "Ridge and hip cap", ridgeCapLf, ridgeCapLf, "lf", roofIds, "Ridge plus hip edge lengths from roof planar facets.");
  push("roofing:ridge_vent", "new", "roofing", "Continuous ridge vent", ridgeVentLf, ridgeVentLf, "lf", rf.roofs.filter((r) => r.ridgeVentLf > 0).map((r) => r.roofId), "Ridge edge length where ridge vent is enabled.");
  push("roofing:underlayment_rolls", "new", "roofing", "Roofing underlayment rolls", ulRolls, ulOrderRolls, "ea", roofIds, "Course-lapped synthetic underlayment rolls across sloped roof facets.");
  push("roofing:ice_and_water_rolls", "new", "roofing", "Ice-and-water shield rolls", iwRolls, iwRolls, "ea", rf.roofs.filter((r) => r.iceAndWater.rollCount > 0).map((r) => r.roofId), "Eave ice-and-water courses plus valley lengths.");
  push("roofing:drip_edge_sticks", "new", "roofing", "Eave and rake drip-edge sticks", dripSticks, dripSticks, "ea", roofIds, "Lap-adjusted eave and rake drip-edge stick count.");
  push("roofing:valley_flashing_sticks", "new", "roofing", "Valley flashing sticks", valleySticks, valleySticks, "ea", rf.roofs.filter((r) => r.valleyFlashingSticks > 0).map((r) => r.roofId), "Lap-adjusted valley flashing sticks along roof valley seams.");
  push("roofing:skylight_curb_kits", "new", "roofing", "Skylight curb flashing kits", skylightKits, skylightKits, "ea", rf.roofs.filter((r) => r.skylightFlashingKits > 0).map((r) => r.roofId), "Explicit skylight override or count of roof openings / hosted voids.");

  const crawlIds = rf.crawlspaces.map((c) => c.slabId);
  const vaporRolls = roundInt(rf.crawlspaces.reduce((s, c) => s + c.vaporBarrier.rollCount, 0));
  const vents = roundInt(rf.crawlspaces.reduce((s, c) => s + (c.ventilation?.minVentCount ?? 0), 0));
  const drainSticks = roundInt(rf.crawlspaces.reduce((s, c) => s + c.drainPipeSticks, 0));
  push("foundation:vapor_barrier_rolls", "new", "foundation", "Crawlspace / basement vapor barrier rolls", vaporRolls, vaporRolls, "ea", crawlIds, "Ground-cover vapor retarder rolls including seam laps and stem-wall turn-up.");
  push("foundation:crawlspace_vents", "new", "foundation", "Crawlspace foundation vents (R408 screening)", vents, vents, "ea", rf.crawlspaces.filter((c) => (c.ventilation?.minVentCount ?? 0) > 0).map((c) => c.slabId), "Required vent count from IRC R408.1/R408.2 ventilation screening.");
  push("foundation:drain_pipe_sticks", "new", "foundation", "Perforated perimeter drain pipe sticks", drainSticks, drainSticks, "ea", crawlIds, "Foundation slab perimeter divided by drain pipe stock length.");

  if (rf.foundationHardware) {
    const hw = rf.foundationHardware;
    const hwIds = hw.anchorBolts.perWall.map((w) => w.wallId);
    push("foundation:anchor_bolts", "new", "foundation", "Sill plate anchor bolts", roundInt(hw.anchorBolts.totalBoltCount), roundInt(hw.anchorBolts.totalBoltCount), "ea", hwIds, "Minimum 2 bolts per wall segment spaced within stated max o.c. and end offset.");
    push("foundation:plate_washers_3x3", "new", "foundation", "3×3 anchor plate washers", roundInt(hw.anchorBolts.plateWasher3x3Count), roundInt(hw.anchorBolts.plateWasher3x3Count), "ea", hwIds, "One 3×3 plate washer per sill anchor bolt.");
    push("foundation:sill_sealer_rolls", "new", "foundation", "Sill sealer foam gasket rolls", roundInt(hw.sillSealer.rollCount), roundInt(hw.sillSealer.rollCount), "ea", hwIds, "Total foundation wall length divided by sill sealer roll length.");
    for (const g of hw.rebar.schedules) {
      const suffix = hw.rebar.schedules.length > 1 ? ":" + g.wallIds.join(",") : "";
      push("foundation:continuous_rebar_sticks" + suffix, "new", "foundation", "Continuous foundation rebar sticks",
        g.totalSticks, g.totalSticks, "ea", g.wallIds,
        g.continuousRuns + " runs of " + lengthText(g.stockLengthMm, units) + " stock with " + lengthText(g.lapSpliceMm, units) + " laps.");
    }
  }

  const flatIds = rf.flatwork.map((f) => f.slabId);
  const gravelCy = round2(rf.flatwork.reduce((s, f) => s + f.baseGravelCy, 0));
  const gravelTons = round2(rf.flatwork.reduce((s, f) => s + f.baseGravelTons, 0));
  const jointLf = round2(rf.flatwork.reduce((s, f) => s + f.controlJointLf, 0));
  push("flatwork:concrete", "new", "flatwork", "Exterior concrete flatwork", round2(rf.flatwork.reduce((s, f) => s + f.netConcreteCy, 0)), round2(rf.flatwork.reduce((s, f) => s + f.orderConcreteCy, 0)), "yd3", flatIds, "Explicit flatwork slabs only (excludes wood decks, crawlspaces, and basements).");
  push("flatwork:base_gravel", "new", "flatwork", "Flatwork compacted base gravel", gravelCy, gravelCy, "yd3", flatIds, `Compacted crushed aggregate beneath flatwork (${gravelTons} tons est.).`);
  push("flatwork:control_joints", "new", "flatwork", "Flatwork sawcut control joints", jointLf, jointLf, "lf", flatIds, "Grid control joint layout derived from flatwork slab bounding axes.");
}

export function appendDeckRows(decks: DeckTakeoffResult, push: PushMasterRow): void {
  const deckIds = decks.decks.map((d) => d.slabId);
  const frameIds = decks.decks.filter((d) => !d.framingOwnedByStructural).map((d) => d.slabId);
  const stairIds = decks.stairs.map((s) => s.stairId);
  const beamSticks = roundInt(decks.decks.reduce((s, d) => s + d.beam.stock.stickCount, 0));
  const beamOrder = roundInt(decks.decks.reduce((s, d) => s + d.beam.stock.orderStickCount, 0));
  const postBases = roundInt(decks.decks.reduce((s, d) => s + d.hardware.postBaseCount, 0));
  const postCaps = roundInt(decks.decks.reduce((s, d) => s + d.hardware.postCapCount, 0));

  const flashed = decks.decks.filter((d) => d.ledgerFlashingMm > 0);
  const flashingLf = round2(flashed.reduce((sum, d) => sum + d.ledgerFlashingMm, 0) / FT_MM);
  push("decks:ledger_flashing", "new", "decks", "Deck ledger flashing", flashingLf, flashingLf, "lf",
    flashed.map((d) => d.slabId), "Specified flashing along the ledger edge.");
  push("decks:joists_and_rim_sticks", "new", "decks", "Deck joists, rim/ledger & blocking sticks", roundInt(decks.totals.joistStickCount), roundInt(decks.totals.orderJoistStickCount), "ea", frameIds, "Cut-stock planned PT deck joists, rim/ledger, and picture-frame blocking.");
  push("decks:beam_sticks", "new", "decks", "Deck support beam sticks", beamSticks, beamOrder, "ea", frameIds, "Cut-stock planned multi-ply deck beam sticks.");
  push("decks:posts", "new", "decks", "Deck support posts", roundInt(decks.totals.postCount), roundInt(decks.totals.postCount), "ea", frameIds, "Post count along deck beam bay lines.");
  push("decks:pier_footing_concrete", "new", "decks", "Deck pier footing concrete", round2(decks.totals.footingVolumeCy), round2(decks.totals.orderFootingVolumeCy), "yd3", deckIds, "Cylindrical pier footing concrete volume (excludes flatwork slabs).");
  push("decks:pier_footing_bags_80lb", "new", "decks", "Deck pier 80-lb concrete bags (alternate)", roundInt(decks.totals.footingBags80Lb), roundInt(decks.totals.footingBags80Lb), "ea", deckIds, "80-lb bag equivalent for deck piers (alternate to ready-mix yd³; do not order both).");
  push("decks:decking_boards", "new", "decks", "Decking field & border boards", roundInt(decks.totals.deckingStickCount), roundInt(decks.totals.orderDeckingStickCount), "ea", deckIds, "Cut-stock planned wood or composite decking sticks.");
  push("decks:joist_hangers", "new", "decks", "Deck joist hangers", roundInt(decks.totals.joistHangerCount), roundInt(decks.totals.joistHangerCount), "ea", frameIds, "Joist hanger count from ledger/freestanding attachment rule.");
  push("decks:beam_seats", "new", "decks", "Deck beam seats", roundInt(decks.totals.beamSeatCount), roundInt(decks.totals.beamSeatCount), "ea", frameIds, "Beam seat connectors at bearing joists.");
  push("decks:hurricane_ties", "new", "decks", "Deck hurricane ties", roundInt(decks.totals.hurricaneTieCount), roundInt(decks.totals.hurricaneTieCount), "ea", frameIds, "Uplift ties at joist-to-beam bearings.");
  push("decks:post_bases", "new", "decks", "Deck post bases", postBases, postBases, "ea", frameIds, "One post base per deck support post.");
  push("decks:post_caps", "new", "decks", "Deck post caps", postCaps, postCaps, "ea", frameIds, "One post cap per deck support post.");
  push("decks:hidden_clips", "new", "decks", "Composite decking hidden fastener clips", roundInt(decks.totals.hiddenClipCount), roundInt(decks.totals.hiddenClipCount), "ea", deckIds, "Hidden clips at joist crossings on composite decks.");
  push("decks:deck_screws", "new", "decks", "Decking face screws", roundInt(decks.totals.deckScrewCount), roundInt(decks.totals.deckScrewCount), "ea", deckIds, "Face screws at joist crossings on wood decks.");
  push("decks:stair_stringers", "new", "decks", "Exterior deck stair stringers", roundInt(decks.totals.stairStringerCount), roundInt(decks.totals.stairStringerCount), "ea", stairIds, "Stringer count derived from stair width and material spacing.");
  push("decks:stair_tread_sticks", "new", "decks", "Exterior deck stair tread board sticks", roundInt(decks.totals.stairTreadStickCount), roundInt(decks.stairs.reduce((s, st) => s + st.treadBoards.orderStickCount, 0)), "ea", stairIds, "Cut-stock planned decking sticks for exterior stair treads.");
  push("decks:stair_riser_sticks", "new", "decks", "Exterior deck stair riser board sticks", roundInt(decks.totals.stairRiserStickCount), roundInt(decks.stairs.reduce((s, st) => s + st.riserBoards.orderStickCount, 0)), "ea", stairIds, "Cut-stock planned riser fascia board sticks.");
}

export function appendInteriorRows(
  model: Pick<ModelState, "elements">,
  interiors: InteriorTakeoffResult,
  push: PushMasterRow,
): void {
  const roomIds = interiors.rooms.map((r) => r.roomId);
  const fps = interiorIndexOf(model.elements).allFootprints;
  const cabIds = (match: (k: string) => boolean): string[] =>
    fps.filter((fp) => fp.cabinetKind !== undefined && match(fp.cabinetKind)).map((fp) => fp.element.id);
  const hwIds = fps.filter((fp) => fp.doorCount > 0 || fp.drawerCount > 0).map((fp) => fp.element.id);

  for (const g of interiors.flooringGroups) {
    const mixed = interiors.flooringGroups.some((other) => other.kind === g.kind && other !== g);
    const key = mixed ? g.kind + ":" + (g.cartonAreaFt2 ?? "bulk") : g.kind;
    push("interiors:flooring:" + key, "new", "interiors", "Finished flooring (" + g.kind + ")",
      round2(g.net), round2(g.order), "ft2", g.ids, "Net room flooring after fixture and casework deductions, plus waste.");
    if (g.cartons !== null) {
      push("interiors:flooring_cartons:" + key, "new", "interiors", "Finished flooring cartons (" + g.kind + ")",
        g.cartons, g.cartons, "ea", g.ids, "Consolidated cartons at " + g.cartonAreaFt2 + " ft²/carton.");
    }
  }

  const baseKinds = new Set(["base", "sink_base", "drawer_base", "corner_base"]);
  push("interiors:casework_lf:base", "new", "interiors", "Base cabinets", round2(interiors.casework.linearFeet.baseLf), round2(interiors.casework.linearFeet.baseLf), "lf", cabIds((k) => baseKinds.has(k)), "Sum of casework footprint lengths by residential.cabinet_kind.");
  push("interiors:casework_lf:upper", "new", "interiors", "Wall upper cabinets", round2(interiors.casework.linearFeet.upperLf), round2(interiors.casework.linearFeet.upperLf), "lf", cabIds((k) => k === "wall_upper"), "Sum of upper cabinet footprint lengths.");
  push("interiors:casework_lf:tall", "new", "interiors", "Tall pantry cabinets", round2(interiors.casework.linearFeet.tallLf), round2(interiors.casework.linearFeet.tallLf), "lf", cabIds((k) => k === "tall_pantry"), "Sum of tall pantry footprint lengths.");
  push("interiors:casework_lf:island", "new", "interiors", "Island base cabinets", round2(interiors.casework.linearFeet.islandLf), round2(interiors.casework.linearFeet.islandLf), "lf", cabIds((k) => k === "island_base"), "Sum of island cabinet footprint lengths.");
  push("interiors:casework_lf:vanity", "new", "interiors", "Bath vanity cabinets", round2(interiors.casework.linearFeet.vanityLf), round2(interiors.casework.linearFeet.vanityLf), "lf", cabIds((k) => k === "bath_vanity"), "Sum of vanity cabinet footprint lengths.");
  push("interiors:casework_lf:tub_shower", "new", "interiors", "Tub/shower enclosure length", round2(interiors.casework.linearFeet.tubShowerLf), round2(interiors.casework.linearFeet.tubShowerLf), "lf", cabIds((k) => k === "tub_shower"), "Sum of tub/shower enclosure footprint lengths.");

  push("interiors:cabinet_pulls_knobs", "new", "interiors", "Cabinet pulls and knobs", roundInt(interiors.casework.hardware.pullsAndKnobsCount), roundInt(interiors.casework.hardware.pullsAndKnobsCount), "ea", hwIds, "1 pull/knob per cabinet door and drawer.");
  push("interiors:cabinet_hinges", "new", "interiors", "Cabinet door hinges", roundInt(interiors.casework.hardware.hingesCount), roundInt(interiors.casework.hardware.hingesCount), "ea", hwIds, "2 hinges per cabinet door.");
  push("interiors:drawer_slides", "new", "interiors", "Cabinet drawer slides (pairs)", roundInt(interiors.casework.hardware.drawerSlidesCount), roundInt(interiors.casework.hardware.drawerSlidesCount), "ea", hwIds, "1 slide pair per cabinet drawer.");

  const cornerBeadLf = round2(interiors.totals.outsideCornerBeadLf);
  const wetBackerFt2 = round2(interiors.totals.wetBackerAreaFt2);
  push("interiors:drywall_sheets", "new", "interiors", "Interior drywall sheets", roundInt(interiors.totals.drywallSheets), roundInt(interiors.totals.drywallSheets), "ea", roomIds, `${round2(interiors.totals.drywallRawAreaFt2)} ft² net wall/drywall ceiling (${round2(interiors.totals.drywallOrderAreaFt2)} ft² w/ waste).`);
  push("interiors:drywall_corner_bead", "new", "interiors", "Drywall outside corner bead", cornerBeadLf, cornerBeadLf, "lf", interiors.rooms.filter((r) => r.outsideCornerBeadLf > 0).map((r) => r.roomId), "Reflex room polygon corners matched to adjacent wall heights.");
  push("interiors:drywall_tape_rolls", "new", "interiors", "Drywall joint tape rolls", roundInt(interiors.totals.tapeRolls), roundInt(interiors.totals.tapeRolls), "ea", roomIds, "Consolidated 250 ft tape rolls across drywall surfaces.");
  push("interiors:drywall_compound_pails", "new", "interiors", "Joint compound pails (4.5 gal)", roundInt(interiors.totals.compoundPails), roundInt(interiors.totals.compoundPails), "ea", roomIds, "Consolidated 4.5-gal pails across drywall surfaces.");
  push("interiors:ceiling_tongue_and_groove", "new", "interiors", "Vaulted tongue-and-groove ceiling", round2(interiors.totals.tongueAndGrooveRawAreaFt2), round2(interiors.totals.tongueAndGrooveOrderAreaFt2), "ft2", interiors.rooms.filter((r) => r.tongueAndGrooveRawAreaFt2 > 0).map((r) => r.roomId), "Room area times ceiling slope factor where ceiling_finish is tongue_and_groove.");
  push("interiors:wet_wall_cement_backer", "new", "interiors", "Wet-wall cement backer board", wetBackerFt2, wetBackerFt2, "ft2", interiors.rooms.filter((r) => r.wetBackerAreaFt2 > 0).map((r) => r.roomId), "Wall span behind tub/shower fixtures to wet_wall_backer_height_mm minus openings.");
  push("interiors:paint_primer", "new", "interiors", "Interior drywall primer", round2(interiors.totals.primerGallonsExact), roundInt(interiors.totals.primerGallonsOrder), "gal", roomIds, "Consolidated primer gallons across drywall walls and painted ceilings.");
  push("interiors:paint_wall_finish", "new", "interiors", "Interior wall finish paint", round2(interiors.totals.wallFinishGallonsExact), roundInt(interiors.totals.wallFinishGallonsOrder), "gal", roomIds, "Consolidated wall finish paint gallons.");
  push("interiors:paint_ceiling_finish", "new", "interiors", "Interior ceiling finish paint", round2(interiors.totals.ceilingFinishGallonsExact), roundInt(interiors.totals.ceilingFinishGallonsOrder), "gal", roomIds, "Consolidated drywall ceiling finish paint gallons.");
  push("interiors:paint_trim_enamel", "new", "interiors", "Interior door & casing trim enamel", round2(interiors.totals.trimEnamelGallonsExact), roundInt(interiors.totals.trimEnamelGallonsOrder), "gal", roomIds, "Consolidated trim enamel gallons for interior doors and casings.");
}

export function appendRemodelRows(
  model: Pick<ModelState, "elements" | "connections" | "settings">,
  remodel: RemodelScopeReport,
  push: PushMasterRow,
): void {
  const org = organizationOf(model);
  const demoWalls = elementsOfKind(model.elements, "wall").filter((e) => phaseDemolishedOf(org, e) !== null).map((e) => e.id);
  const demoSlabs = elementsOfKind(model.elements, "slab").filter((e) => phaseDemolishedOf(org, e) !== null).map((e) => e.id);
  const demoRoofs = recordsOfKinds(model.elements, [ARCH_ROOF_KIND]).filter((e) => phaseDemolishedOf(org, e) !== null).map((e) => e.id);
  const demoOps = elementsOfKind(model.elements, "opening").filter((e) => phaseDemolishedOf(org, e) !== null).map((e) => e.id);

  push("demo:walls", "demo", "demolition", `Demolish walls (${remodel.demolition.wallCount} ea)`, round2(remodel.demolition.wallSf), round2(remodel.demolition.wallSf), "sf", demoWalls, `02-100 demo walls (${remodel.demolition.wallLf} LF).`);
  push("demo:slabs", "demo", "demolition", `Demolish slabs (${remodel.demolition.slabCount} ea)`, round2(remodel.demolition.slabSf), round2(remodel.demolition.slabSf), "sf", demoSlabs, `02-100 demo slabs (${remodel.demolition.slabConcreteCy} yd³ solid concrete).`);
  push("demo:roofs", "demo", "demolition", `Demolish roofs (${remodel.demolition.roofCount} ea)`, round2(remodel.demolition.roofSf), round2(remodel.demolition.roofSf), "sf", demoRoofs, "02-100 demo roof areas.");
  push("demo:openings", "demo", "demolition", `Demolish doors/windows (${remodel.demolition.openingCount} ea)`, round2(remodel.demolition.openingSf), round2(remodel.demolition.openingSf), "sf", demoOps, "02-100 demo openings.");
  push("demo:debris_haul", "demo", "demolition", "Estimated demolition debris haul", round2(remodel.demolition.solidDebrisCy), round2(remodel.demolition.estimatedDebrisCy), "yd3", [...demoWalls, ...demoSlabs, ...demoRoofs], `Loose debris bulking factor ${remodel.demolition.bulkingFactor}× over solid volume.`);

  const bearing = remodel.tieIns.cutIns.filter((c) => c.isLoadBearing);
  const nonBearing = remodel.tieIns.cutIns.filter((c) => !c.isLoadBearing);
  push("tie_in:cut_in_load_bearing", "tie_in", "tie_ins", "Load-bearing wall opening cut-ins", bearing.length, bearing.length, "ea", bearing.flatMap((c) => [c.openingId, c.hostWallId]), "02-170 later-phase openings cut into existing load-bearing walls (requires shoring/header).");
  push("tie_in:cut_in_non_bearing", "tie_in", "tie_ins", "Non-bearing wall opening cut-ins", nonBearing.length, nonBearing.length, "ea", nonBearing.flatMap((c) => [c.openingId, c.hostWallId]), "02-170 later-phase openings cut into existing non-bearing walls.");
  push("tie_in:wall_abutments", "tie_in", "tie_ins", "New-to-existing wall abutments", remodel.tieIns.wallAbutments.length, remodel.tieIns.wallAbutments.length, "ea", remodel.tieIns.wallAbutments.flatMap((a) => [a.newWallId, a.existingWallId]), "02-170 new walls contacting existing walls in a later phase.");
  push("tie_in:roof_tie_ins", "tie_in", "tie_ins", "New roof to existing wall tie-ins", remodel.tieIns.roofTieIns.length, remodel.tieIns.roofTieIns.length, "ea", remodel.tieIns.roofTieIns.flatMap((t) => [t.roofId, t.existingWallId]), "02-170 later-phase roof edges contacting existing walls.");
}
