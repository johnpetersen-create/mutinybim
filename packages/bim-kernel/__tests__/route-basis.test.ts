// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  executeCommand,
  reviewRouteBasis,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type RunSegment,
} from "../src";

installFirstPartyAddOns();

function build(commands: readonly Command[]): ModelState {
  const empty: ModelState = { modelId: "route-basis-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () =>
    [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...commands].reduce((model, command) => {
      const r = executeCommand(model, command);
      if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
      return r.model;
    }, empty),
  );
}

describe("reviewRouteBasis (kernel primitive)", () => {
  it("resolves catalogued copper, steel and PVC pipes and their fittings with exact OD, ID, wall and end types", () => {
    const model = build([
      {
        type: "route_run",
        idPrefix: "cw",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 50.8, material: "copper" },
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
        elevationMm: 2800,
        insulation: { kind: "wrap", thicknessMm: 25.4, material: "fiberglass" },
        points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }],
      },
      {
        type: "route_run",
        idPrefix: "hw",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 50.8, material: "steel", spec: "sch40" },
        system: { id: "sys-hw", kind: "chilled_water_supply", name: "Chilled Water" },
        elevationMm: 2600,
        points: [{ x: 0, y: 2000 }, { x: 4000, y: 2000 }],
      },
      {
        type: "route_run",
        idPrefix: "san",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 76.2, material: "pvc" },
        system: { id: "sys-san", kind: "sanitary", name: "Sanitary" },
        elevationMm: 2200,
        points: [{ x: 0, y: 4000 }, { x: 4000, y: 4000 }],
      },
    ]);

    const cwReview = reviewRouteBasis(model, { system: "sys-cw" });
    expect(cwReview.kind).toBe("native_route_basis_review");
    expect(cwReview.system).toMatchObject({ id: "sys-cw", domain: "pipe" });
    expect(cwReview.counts).toEqual({ total: 3, catalogueRow: 3, envelopeOnly: 0, sizeNotInCatalogue: 0, noStockProduct: 0 });
    expect(cwReview.excluded).toEqual([]);

    const seg = cwReview.members.find((m) => m.id === "cw-s1");
    expect(seg).toMatchObject({
      kind: "run_segment",
      basis: "catalogue_row",
      reason: null,
      productId: "plumbing_gas.copper_type_l",
      productName: "Copper tube, type L",
      standard: "ASTM B88",
      materialId: "copper",
      materialName: "Copper",
      schedule: "type_l",
      scheduleLabel: "type L",
      nominalMm: 50.8,
      outsideDiameterMm: 53.975,
      insideDiameterMm: 50.419,
      wallThicknessMm: 1.778,
      insulation: { kind: "wrap", thicknessMm: 25.4, material: "fiberglass" },
      outerEnvelope: { shape: "round", diameterMm: 104.775 },
      clearInside: null,
    });
    expect(seg?.endTypes.length).toBeGreaterThan(0);
    expect(seg?.defaultEndType).not.toBeNull();

    const elbow = cwReview.members.find((m) => m.id === "cw-f1");
    expect(elbow).toMatchObject({
      kind: "run_fitting",
      fittingType: "elbow",
      basis: "catalogue_row",
      outsideDiameterMm: 53.975,
      insideDiameterMm: 50.419,
    });
    expect(elbow?.joint).not.toBeNull();
    expect(elbow?.ports).toHaveLength(2);

    const mixed = reviewRouteBasis(model, { members: ["hw-s1", "san-s1"] });
    expect(mixed.system).toBeNull();
    expect(mixed.counts).toEqual({ total: 2, catalogueRow: 2, envelopeOnly: 0, sizeNotInCatalogue: 0, noStockProduct: 0 });
    expect(mixed.members.find((m) => m.id === "hw-s1")).toMatchObject({
      basis: "catalogue_row",
      standard: "ASTM A53 / ASME B36.10M",
      schedule: "sch40",
      outsideDiameterMm: 60.325,
      insideDiameterMm: 52.502,
      wallThicknessMm: 3.912,
    });
    expect(mixed.members.find((m) => m.id === "san-s1")).toMatchObject({
      basis: "catalogue_row",
      materialId: "pvc",
      outsideDiameterMm: 88.9,
      insideDiameterMm: 77.927,
    });
  });

  it("reports per-port basis on a reducing fitting without fabricating a single diameter", () => {
    const model = build([
      {
        type: "route_run",
        idPrefix: "cw",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 50.8, material: "copper" },
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
        elevationMm: 2800,
        points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }],
      },
      {
        type: "route_run",
        idPrefix: "cw2",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 38.1, material: "copper" },
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
        from: { kind: "run_end", elementId: "cw-s1", port: "end" },
        points: [{ x: 4000, y: 0 }],
      },
    ]);

    const review = reviewRouteBasis(model, { system: "sys-cw" });
    const reducer = review.members.find((m) => m.kind === "run_fitting" && m.fittingType === "transition");
    expect(reducer).toBeDefined();
    expect(reducer).toMatchObject({
      basis: "catalogue_row",
      productId: "plumbing_gas.copper_type_l",
      nominalMm: null,
      outsideDiameterMm: null,
      insideDiameterMm: null,
    });
    expect(reducer?.ports?.map((p) => p.outsideDiameterMm).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([41.275, 53.975]);
  });

  it("explicitly reports size_not_in_catalogue and no_stock_product without guessing OD or ID", () => {
    const base = build([
      {
        type: "route_run",
        idPrefix: "cw",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 50.8, material: "copper" },
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
        elevationMm: 2800,
        points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }],
      },
      {
        type: "route_run",
        idPrefix: "tray",
        levelId: "L1",
        domain: "profile",
        size: { shape: "rect", width: 300, height: 100, openWallMm: 2 },
        system: { id: "sys-tray", kind: "electrical.data_tray", name: "Tray" },
        elevationMm: 2800,
        points: [{ x: 0, y: 1000 }, { x: 2000, y: 1000 }],
      },
      {
        type: "route_run",
        idPrefix: "bus",
        levelId: "L1",
        domain: "profile",
        size: { shape: "rect", width: 200, height: 120 },
        system: { id: "sys-bus", kind: "electrical.busway_path", name: "Busway" },
        elevationMm: 2800,
        points: [{ x: 0, y: 2000 }, { x: 2000, y: 2000 }],
      },
      {
        type: "route_run",
        idPrefix: "sa",
        levelId: "L1",
        domain: "duct",
        size: { shape: "rect", width: 508, height: 304.8 },
        system: { id: "sys-sa", kind: "supply_air", name: "Supply" },
        elevationMm: 3000,
        insulation: { kind: "liner", thicknessMm: 25.4 },
        points: [{ x: 0, y: 3000 }, { x: 2000, y: 3000 }],
      },
      {
        type: "route_run",
        idPrefix: "emt",
        levelId: "L1",
        domain: "conduit",
        size: { shape: "conduit", tradeSizeMm: 25.4, conduitType: "emt" },
        system: { id: "sys-pwr", kind: "power", name: "Power" },
        elevationMm: 2700,
        points: [{ x: 0, y: 4000 }, { x: 2000, y: 4000 }],
      },
    ]);

    // Inject an unlisted 7 in. (177.8 mm) nominal size on a copy to verify honest non-fabrication.
    const cwSeg = base.elements["cw-s1"] as RunSegment;
    const unlisted: RunSegment = { ...cwSeg, id: asElementId("cw-unlisted"), size: { shape: "pipe", nominalMm: 177.8, material: "copper" } };
    const unknownSpec: RunSegment = { ...cwSeg, id: asElementId("cw-badspec"), size: { shape: "pipe", nominalMm: 50.8, material: "copper", spec: "custom_unlisted" } };
    const model: ModelState = {
      ...base,
      elements: { ...base.elements, [unlisted.id]: unlisted, [unknownSpec.id]: unknownSpec },
    };

    const review = reviewRouteBasis(model, {
      members: ["cw-unlisted", "cw-badspec", "tray-s1", "bus-s1", "sa-s1", "emt-s1"],
    });
    expect(review.counts).toEqual({ total: 6, catalogueRow: 0, envelopeOnly: 1, sizeNotInCatalogue: 1, noStockProduct: 4 });

    expect(review.members.find((m) => m.id === "cw-unlisted")).toMatchObject({
      basis: "size_not_in_catalogue",
      productId: "plumbing_gas.copper_type_l",
      outsideDiameterMm: null,
      insideDiameterMm: null,
      wallThicknessMm: null,
      outerEnvelope: null,
      reason: expect.stringMatching(/isn't made in 7"/i),
    });

    expect(review.members.find((m) => m.id === "cw-badspec")).toMatchObject({
      basis: "no_stock_product",
      productId: null,
      outsideDiameterMm: null,
      insideDiameterMm: null,
      outerEnvelope: null,
      reason: expect.stringMatching(/copper doesn't come in custom unlisted/i),
    });

    expect(review.members.find((m) => m.id === "tray-s1")).toMatchObject({
      basis: "no_stock_product",
      outsideDiameterMm: null,
      insideDiameterMm: null,
      authoredSize: { shape: "rect", widthMm: 300, heightMm: 100, openWallMm: 2 },
      outerEnvelope: { shape: "rect", widthMm: 300, heightMm: 100 },
      reason: expect.stringMatching(/Open rectangular profile has no stock product/),
    });

    expect(review.members.find((m) => m.id === "bus-s1")).toMatchObject({
      basis: "no_stock_product",
      outsideDiameterMm: null,
      insideDiameterMm: null,
      authoredSize: { shape: "rect", widthMm: 200, heightMm: 120 },
      outerEnvelope: { shape: "rect", widthMm: 200, heightMm: 120 },
      reason: expect.stringMatching(/Enclosed rectangular profile has no stock product/),
    });

    expect(review.members.find((m) => m.id === "sa-s1")).toMatchObject({
      basis: "no_stock_product",
      outsideDiameterMm: null,
      insideDiameterMm: null,
      outerEnvelope: { shape: "rect", widthMm: 508, heightMm: 304.8 },
      clearInside: { shape: "rect", widthMm: 457.2, heightMm: 254 },
      insulation: { kind: "liner", thicknessMm: 25.4, surface: "faced" },
      reason: expect.stringMatching(/Rectangular section has no stock product/),
    });

    expect(review.members.find((m) => m.id === "emt-s1")).toMatchObject({
      basis: "envelope_only",
      envelopeBasis: "standard",
      insideDiameterMm: null,
      wallThicknessMm: null,
      reason: expect.stringMatching(/Standard outside diameter.*not resolved from a single stock product row/),
    });
    expect(review.members.find((m) => m.id === "emt-s1")?.outsideDiameterMm).toBeCloseTo(29.54, 1);
  });

  it("records excluded ids accurately when scoped to a system", () => {
    const model = build([
      {
        type: "route_run",
        idPrefix: "cw",
        levelId: "L1",
        domain: "pipe",
        size: { shape: "pipe", nominalMm: 50.8, material: "copper" },
        system: { id: "sys-cw", kind: "domestic_cold_water", name: "Cold Water" },
        elevationMm: 2800,
        points: [{ x: 0, y: 0 }, { x: 2000, y: 0 }],
      },
      {
        type: "route_run",
        idPrefix: "bus",
        levelId: "L1",
        domain: "profile",
        size: { shape: "rect", width: 200, height: 120 },
        system: { id: "sys-bus", kind: "electrical.busway_path", name: "Busway" },
        elevationMm: 2800,
        points: [{ x: 0, y: 1000 }, { x: 2000, y: 1000 }],
      },
    ]);

    const review = reviewRouteBasis(model, { system: "sys-cw", members: ["cw-s1", "bus-s1", "L1", "ghost"] });
    expect(review.members.map((m) => m.id)).toEqual(["cw-s1"]);
    expect(review.excluded).toEqual([
      { id: "L1", reason: "not_a_route_piece" },
      { id: "bus-s1", reason: "different_system" },
      { id: "ghost", reason: "missing" },
    ]);
  });
});
