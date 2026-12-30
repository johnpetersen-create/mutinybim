// SPDX-License-Identifier: Apache-2.0
// Recorded from checks.servicesIn on the Showcase by packages/bim-script/__tests__/services-in.test.ts. Don't edit it by hand.
import type { FloorCeilingServiceRow, HiddenServiceRow } from "./showcase-hidden-services";

export const RECORDED_HIDDEN_SERVICES: readonly HiddenServiceRow[] = [
  {
    "id": "rec-102",
    "kind": "electrical device",
    "what": "GFCI-R1",
    "size": "",
    "depthMm": 0,
    "circuit": "LP-1-1"
  },
  {
    "id": "vent-lav102-f1",
    "kind": "pipe",
    "what": "Vent",
    "size": "1½\" PVC",
    "depthMm": 0,
    "circuit": ""
  },
  {
    "id": "vent-lav102-s1",
    "kind": "pipe",
    "what": "Vent",
    "size": "1½\" PVC",
    "depthMm": 0,
    "circuit": ""
  },
  {
    "id": "vent-lav102-s2",
    "kind": "pipe",
    "what": "Vent",
    "size": "1½\" PVC",
    "depthMm": 0,
    "circuit": ""
  },
  {
    "id": "vent-lav102-f2",
    "kind": "pipe",
    "what": "Vent",
    "size": "1½\" PVC",
    "depthMm": 32.7,
    "circuit": ""
  },
  {
    "id": "vent-l1-east-s2",
    "kind": "pipe",
    "what": "Vent",
    "size": "2\" PVC",
    "depthMm": 71.3,
    "circuit": ""
  }
];

/** Services near the cut whose bodies couldn't be read, so the read couldn't say whether the cut meets them. */
export const RECORDED_HIDDEN_SERVICES_NOT_CHECKED: readonly { readonly id: string; readonly reason: string }[] = [];

export const RECORDED_FLOOR_CEILING_SERVICES: readonly FloorCeilingServiceRow[] = [
  {
    "zone": "floor",
    "id": "san-wc3-f1",
    "kind": "pipe",
    "what": "Sanitary",
    "size": "3\" PVC",
    "depthMm": 0,
    "circuit": ""
  },
  {
    "zone": "floor",
    "id": "san-wc3-s1",
    "kind": "pipe",
    "what": "Sanitary",
    "size": "3\" PVC",
    "depthMm": 0,
    "circuit": ""
  },
  {
    "zone": "floor",
    "id": "wc-201",
    "kind": "plumbing fixture",
    "what": "WC-3",
    "size": "",
    "depthMm": 0,
    "circuit": ""
  },
  {
    "zone": "opening",
    "id": "dcw-riser-s2",
    "kind": "pipe",
    "what": "Domestic cold water",
    "size": "1\" copper",
    "depthMm": 0,
    "circuit": ""
  },
  {
    "zone": "opening",
    "id": "dcw-riser-s3",
    "kind": "pipe",
    "what": "Domestic cold water",
    "size": "1\" copper",
    "depthMm": 0,
    "circuit": ""
  },
  {
    "zone": "ceiling",
    "id": "lt-11",
    "kind": "lighting fixture",
    "what": "F1-12",
    "size": "",
    "depthMm": 0,
    "circuit": "HP-1-9"
  },
  {
    "zone": "ceiling",
    "id": "san-wc3-f1",
    "kind": "pipe",
    "what": "Sanitary",
    "size": "3\" PVC",
    "depthMm": 570.1,
    "circuit": ""
  },
  {
    "zone": "ceiling",
    "id": "san-wc3-s2",
    "kind": "pipe",
    "what": "Sanitary",
    "size": "3\" PVC",
    "depthMm": 575.5,
    "circuit": ""
  }
];

/** Services near the floor, the riser opening or the ceiling whose bodies couldn't be read. */
export const RECORDED_FLOOR_CEILING_NOT_CHECKED: readonly { readonly id: string; readonly reason: string }[] = [];
