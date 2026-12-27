/**
 * @jest-environment node
 *
 * This release advertises `grids:arc` on both sides, so an arc grid line can
 * be sent between them. An older peer's list does not have it, and the kernel
 * refuses the write in words instead of storing the arc's chord.
 */
import { GRIDS_ARC_FEATURE } from "@permitzip/bim-kernel";
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES, clientProtocol, peerHas, serverProtocol } from "../src/protocol-version";

it("both sides of this release read a grid line on an arc", () => {
  expect(PROTOCOL_FEATURES.gridsArc).toBe(GRIDS_ARC_FEATURE);
  expect(CLIENT_FEATURES).toContain(GRIDS_ARC_FEATURE);
  expect(SERVER_FEATURES).toContain(GRIDS_ARC_FEATURE);
  expect(peerHas(serverProtocol(), GRIDS_ARC_FEATURE)).toBe(true);
  expect(peerHas(clientProtocol(), GRIDS_ARC_FEATURE)).toBe(true);
});
