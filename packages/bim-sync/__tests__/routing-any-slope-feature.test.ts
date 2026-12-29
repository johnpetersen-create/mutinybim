/**
 * @jest-environment node
 *
 * This release advertises `routing:any_slope`, so a duct at any slope is drawn between a client and model server of
 * this release. An older peer's list does not contain it, and the kernel refuses to draw such a duct while one is
 * connected (its own check would refuse the duct at every later edit).
 */
import { ROUTING_ANY_SLOPE_FEATURE } from "@permitzip/bim-kernel";
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES, clientProtocol, peerHas, serverProtocol } from "../src/protocol-version";

it("both sides of this release advertise ducts at any slope", () => {
  expect(PROTOCOL_FEATURES.routingAnySlope).toBe(ROUTING_ANY_SLOPE_FEATURE);
  expect(CLIENT_FEATURES).toContain(ROUTING_ANY_SLOPE_FEATURE);
  expect(SERVER_FEATURES).toContain(ROUTING_ANY_SLOPE_FEATURE);
  expect(peerHas(serverProtocol(), ROUTING_ANY_SLOPE_FEATURE)).toBe(true);
  expect(peerHas(clientProtocol(), ROUTING_ANY_SLOPE_FEATURE)).toBe(true);
});
