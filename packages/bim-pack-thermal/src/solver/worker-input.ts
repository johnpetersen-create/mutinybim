// SPDX-License-Identifier: Apache-2.0

import { contentDigestOfSync, utf8Bytes } from "@permitzip/bim-kernel";

/** The epJSON describes the station, but the worker receives hourly weather separately. */
export function weatherFingerprintFields(epwText: string | undefined): { readonly epwDigest?: string } {
  return epwText === undefined ? {} : { epwDigest: contentDigestOfSync(utf8Bytes(epwText), "sha384") };
}
