/** @jest-environment node */
import { GRAPHIC_STYLES_FEATURE } from "@permitzip/bim-kernel";
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES } from "../src/protocol-version";

describe("drafting:graphic_styles protocol registration", () => {
  it("is declared by the client and the server, so a peer without it is recognised as older", () => {
    expect(PROTOCOL_FEATURES.draftingGraphicStyles).toBe(GRAPHIC_STYLES_FEATURE);
    expect(CLIENT_FEATURES).toContain(GRAPHIC_STYLES_FEATURE);
    expect(SERVER_FEATURES).toContain(GRAPHIC_STYLES_FEATURE);
  });
});
