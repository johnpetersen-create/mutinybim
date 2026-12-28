// Moved to the bim-authorship package. This file keeps the old kernel path
// working; import from "@permitzip/bim-authorship" in new code.
export { base64UrlDecode, base64UrlEncode, checkWebAuthnRegistration, COSE_ES256, createWebAuthnIdentityProvider, derToP1363, hexToBytes, originMatchesRpId, packWebAuthnSignature, unpackWebAuthnSignature, verifyWebAuthnEnvelope, verifyWebAuthnEs256, WEBAUTHN_ES256_ALG, webAuthnChallengeFor, webAuthnEnvelope } from "@permitzip/bim-authorship";
export type { WebAuthnAssertion, WebAuthnCheck, WebAuthnExpectation, WebAuthnKeyRecord, WebAuthnRegistration, WebAuthnRelyingParty } from "@permitzip/bim-authorship";
