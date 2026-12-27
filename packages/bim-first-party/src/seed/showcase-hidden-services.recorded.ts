// SPDX-License-Identifier: Apache-2.0
// Recorded from checks.servicesIn on the Showcase by packages/bim-script/__tests__/services-in.test.ts. Don't edit it by hand.
import type { HiddenServiceRow } from "./showcase-hidden-services";

export const RECORDED_HIDDEN_SERVICES: readonly HiddenServiceRow[] = [
  {
    "id": "rec-102",
    "kind": "electrical device",
    "what": "GFCI-R1",
    "size": "",
    "depth": "0.0 in",
    "circuit": "LP-1-1"
  },
  {
    "id": "vent-lav102-f1",
    "kind": "pipe",
    "what": "Vent",
    "size": "1½\" PVC",
    "depth": "0.0 in",
    "circuit": ""
  },
  {
    "id": "vent-lav102-s1",
    "kind": "pipe",
    "what": "Vent",
    "size": "1½\" PVC",
    "depth": "0.0 in",
    "circuit": ""
  },
  {
    "id": "vent-lav102-s2",
    "kind": "pipe",
    "what": "Vent",
    "size": "1½\" PVC",
    "depth": "0.0 in",
    "circuit": ""
  },
  {
    "id": "vent-l1-east-s2",
    "kind": "pipe",
    "what": "Vent",
    "size": "2\" PVC",
    "depth": "2.8 in",
    "circuit": ""
  }
];

/** Services near the cut whose bodies couldn't be read, so the read couldn't say whether the cut meets them. */
export const RECORDED_HIDDEN_SERVICES_NOT_CHECKED: readonly { readonly id: string; readonly reason: string }[] = [
  {
    "id": "co-lav1",
    "reason": "it has no body to read"
  },
  {
    "id": "co-lav2",
    "reason": "it has no body to read"
  }
];
