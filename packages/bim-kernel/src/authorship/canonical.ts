// Moved to the bim-authorship package. This file keeps the old kernel path
// working; import from "@permitzip/bim-authorship" in new code.
export { ARCHIVAL_CONTENT_DIGEST_ALGORITHM, canonicalBytes, canonicalize, CanonicalJsonError, CONTENT_DIGEST_RE, contentDigestOf, matchesContentDigest, parseContentDigest, parseDigest, payloadDigest, sha256, sha256HexOf, toHex, utf8Bytes } from "@permitzip/bim-authorship";
export type { ContentDigest, ContentDigestAlgorithm } from "@permitzip/bim-authorship";
