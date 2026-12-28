// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync } from "node:crypto";

// ML-DSA-87 is native from Node 24.7 (OpenSSL 3.5). On an older runtime these cases skip; the rest still run.
const HAS_ML_DSA_87 = (() => {
  try {
    generateKeyPairSync("ml-dsa-87" as Parameters<typeof generateKeyPairSync>[0]);
    return true;
  } catch {
    return false;
  }
})();
export const withMlDsa = HAS_ML_DSA_87 ? it : it.skip;
