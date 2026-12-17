import type { RunSize } from "@permitzip/bim-kernel";
import { conduitEnvelope, conduitOutsideDiameterMm } from "../src/conduit/products";

const way = (conduitType: Extract<RunSize, { shape: "conduit" }>["conduitType"], inches: number): RunSize =>
  ({ shape: "conduit", conduitType, tradeSizeMm: inches * 25.4 });

it("never borrows an outside diameter for an unsupported product or trade size", () => {
  expect(conduitOutsideDiameterMm(way("imc", 5))).toBeNull();
  expect(conduitOutsideDiameterMm(way("emt", 6))).toBeNull();
  expect(conduitOutsideDiameterMm(way("fmc", 1))).toBeNull();
  expect(conduitOutsideDiameterMm(way("rmc", 5))).toBeCloseTo(141.3, 2);
});

it("distinguishes a clearance bound from physical dimensions even at the same diameter", () => {
  expect(conduitEnvelope(way("imc", 4))).toEqual({ diameterMm: 114.3, basis: "upper_bound" });
  expect(conduitEnvelope(way("rmc", 4))).toEqual({ diameterMm: 114.3, basis: "standard" });
  expect(conduitEnvelope(way("pvc", NaN))).toBeNull();
  expect(conduitEnvelope(way("ser", 2))).toBeNull();
  expect(conduitEnvelope(way("seu", 2))).toBeNull();
});
