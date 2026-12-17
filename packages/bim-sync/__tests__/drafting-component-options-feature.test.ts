/**
 * @jest-environment node
 *
 * This release advertises `drafting:component_options`, so a parametric detail
 * component's options are stored between a client and model server of this
 * release. An older peer's list does not contain it, and the kernel refuses
 * to store options while one is connected (it would draw the default form).
 */
import { DRAFTING_COMPONENT_OPTIONS_FEATURE } from "@permitzip/bim-kernel";
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES, clientProtocol, peerHas, serverProtocol } from "../src/protocol-version";

describe("drafting component options protocol", () => {
  it("both sides of this release advertise component options", () => {
    expect(PROTOCOL_FEATURES.draftingComponentOptions).toBe(DRAFTING_COMPONENT_OPTIONS_FEATURE);
    expect(CLIENT_FEATURES).toContain(DRAFTING_COMPONENT_OPTIONS_FEATURE);
    expect(SERVER_FEATURES).toContain(DRAFTING_COMPONENT_OPTIONS_FEATURE);
    expect(peerHas(serverProtocol(), DRAFTING_COMPONENT_OPTIONS_FEATURE)).toBe(true);
    expect(peerHas(clientProtocol(), DRAFTING_COMPONENT_OPTIONS_FEATURE)).toBe(true);
  });
});
