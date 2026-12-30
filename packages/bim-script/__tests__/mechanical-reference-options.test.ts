/**
 * @jest-environment node
 *
 * The script reference taught options these helpers refuse or don't read.
 */
// SPDX-License-Identifier: Apache-2.0
import { DUCT_MATERIALS, routeFittingSlots } from "@permitzip/bim-kernel";
import { kitTypes, searchReference } from "../src/reference";

const taught = (name: string) => kitTypes().topic(name, Infinity)?.declaration ?? "";
/** The members of the first union `where` finds, as they are written. */
const union = (declaration: string, where: RegExp) => (where.exec(declaration)?.[1] ?? "").split(" | ").sort();
const written = (values: readonly string[]) => values.map((value) => JSON.stringify(value)).sort();

it("teaches the duct materials and duct fitting slots setSystemDesign takes", () => {
  const design = taught("MechanicalSystemDesignSpec");
  expect(union(design, /readonly material\?: ([^;]*);/)).toEqual(written(DUCT_MATERIALS));
  expect(union(design, /readonly fittingDefaults\?: Partial<Record<([^,]*),/)).toEqual(written(routeFittingSlots("duct", false)));
});

it("teaches the humidity option psychrometrics reads", () => {
  const air = taught("PsychrometricAirInput");
  expect(air).toContain("readonly dryBulb: Measure | number;");
  expect(air).toContain("readonly relativeHumidityPct?: number;");
  expect(air).not.toMatch(/relativeHumidity\b/);
});

it.each(["glass wall solar gain", "canopy shading"])("finds the design day calculation for %s", (query) => {
  expect(searchReference(query, 3).map(hit => hit.name)).toContain("mechanical.designDayLoads");
});
