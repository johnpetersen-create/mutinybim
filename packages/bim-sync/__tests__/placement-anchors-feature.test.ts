/** @jest-environment node */
import { DIMENSION_FIXED_UNITS_FEATURE, PLACEMENT_ANCHORS_FEATURE, SLABS_EDGE_THICKENING_FEATURE, VIEW_3D_ANNOTATIONS_FEATURE } from "@permitzip/bim-kernel";
import { clientProtocol, peerHas, serverProtocol } from "../src/protocol-version";

it("advertises plan placement anchors, dimensions that keep their units, slab edges and locked 3D annotations together on both peers", () => {
  for (const protocol of [clientProtocol(), serverProtocol()]) {
    expect(peerHas(protocol, PLACEMENT_ANCHORS_FEATURE)).toBe(true);
    expect(peerHas(protocol, DIMENSION_FIXED_UNITS_FEATURE)).toBe(true);
    expect(peerHas(protocol, SLABS_EDGE_THICKENING_FEATURE)).toBe(true);
    expect(peerHas(protocol, VIEW_3D_ANNOTATIONS_FEATURE)).toBe(true);
  }
});
