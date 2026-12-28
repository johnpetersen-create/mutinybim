/** Use the shared authorship readers on the checkout's Node 22 floor. */
import { tsImport } from "tsx/esm/api";

const authorship = await tsImport("@permitzip/bim-authorship", import.meta.url);
export const { readSignatureEnvelope, writeSignatureEnvelope } = authorship;

export function isSha384(value) {
  return typeof value === "string" && authorship.CONTENT_DIGEST_RE.test(value) && authorship.parseDigest(value)?.alg === "sha384";
}
