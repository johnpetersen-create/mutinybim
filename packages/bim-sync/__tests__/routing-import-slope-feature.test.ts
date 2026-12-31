/**
 * @jest-environment node
 *
 * This release advertises `routing:import_slope`, so a drain a file draws too flat comes in. An older peer's list does
 * not contain it, and the import leaves such drains on the linked model while one is connected.
 */
import { ROUTING_IMPORT_SLOPE_FEATURE } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, clientProtocol, peerHas, serverProtocol } from "../src/protocol-version";

it("both sides of this release advertise drains at their import slope", () => {
  expect(PROTOCOL_FEATURES.routingImportSlope).toBe(ROUTING_IMPORT_SLOPE_FEATURE);
  expect([serverProtocol(), clientProtocol()].map((p) => peerHas(p, ROUTING_IMPORT_SLOPE_FEATURE))).toEqual([true, true]);
});
