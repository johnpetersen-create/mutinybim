/** @jest-environment node */
import { routes, units, type ScriptContext } from "@permitzip/bim-script";

test.each([null, undefined, 0, -3, NaN, Infinity])("duct bank refuses missing or invalid OD (%s) before routing a way", (outsideDiameterMm) => {
  const read = jest.fn(() => ({ products: [{ type: "pvc", ductBank: true, sizes: [{ tradeSizeMm: 101.6, outsideDiameterMm }] }] }));
  const edit = jest.fn();
  const ctx = { read, edit } as unknown as ScriptContext;
  expect(() => routes.ductBank(ctx, {
    level: "L1", size: routes.conduit(units.in(4), "pvc"), system: { id: "site", kind: "power" },
    rows: 1, columns: 2, spacing: units.in(4.25), height: units.ft(-3),
    points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(10), y: units.ft(0) }],
  })).toThrow(/No outside diameter for this PVC trade size/);
  expect(read).toHaveBeenCalledWith("electrical.conduit_products", { type: "pvc" });
  expect(edit).not.toHaveBeenCalled();
});
