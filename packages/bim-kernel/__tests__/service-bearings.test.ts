/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { activeServiceRegistry, isLegalTurnAngle, legalRunAngles, SERVICE_POINT, serviceById } from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";

it("a service can free straight pipe bearings without freeing elbow turns or other services", () => {
  const base = serviceById("domestic_cold_water", activeServiceRegistry());
  if (!base) throw new Error("The reference pipe service is missing");
  const service = { ...base, id: "zzbearing.pipe", label: "Surveyed pipe", arbitraryPipeHeadings: true };
  const addOn = definePack({ id: "zzbearing", name: "Test bearing", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(SERVICE_POINT, [service]),
  ]);
  const input = { domain: "pipe" as const, systemKind: service.id, discreteTurnAngles: [45, 90] };
  withPackSet(PackSet.create([addOn]), () => {
    const legal = legalRunAngles(input);
    expect(legal.arbitraryHeadings).toBe(true);
    expect(legal.allowsAnyAngle).toBe(false);
    expect(isLegalTurnAngle(legal, 45)).toBe(true);
    expect(isLegalTurnAngle(legal, 7)).toBe(false);
    expect(legalRunAngles({ ...input, systemKind: base.id }).arbitraryHeadings).not.toBe(true);
  });
  expect(legalRunAngles(input).arbitraryHeadings).not.toBe(true);
});
