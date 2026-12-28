/** @jest-environment node */
import { VIEW_TITLE_TEXT_STYLE_FEATURE } from "@permitzip/bim-kernel";
import { clientProtocol, peerHas, serverProtocol } from "../src/protocol-version";

it("advertises text types for view titles on both peers", () => {
  for (const peer of [clientProtocol(), serverProtocol()]) expect(peerHas(peer, VIEW_TITLE_TEXT_STYLE_FEATURE)).toBe(true);
});
