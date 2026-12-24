/**
 * The certificate each browser proves itself with when two of them connect. Left alone, a browser makes a P-256 one,
 * which docs/CRYPTOGRAPHY.md doesn't allow. RSA-3072 is its interim for browsers, and the strongest that Chromium 159
 * makes quickly: it refuses P-384, and refuses SHA-384 with RSA.
 */
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
/** A page can stay open longer than a certificate lasts (30 days in Chromium). */
const SPARE_MS = 24 * 60 * 60_000;

let made: Promise<RTCCertificate | null> | undefined;

/** One per page, since making it takes about half a second. Ask before joining. Null: this browser can't, so it has no voice. */
export async function voiceCertificate(): Promise<RTCCertificate | null> {
  const kept = await made;
  if (kept && kept.expires - Date.now() > SPARE_MS) return kept;
  if (kept || !made) made = make();
  return made;
}

async function make(): Promise<RTCCertificate | null> {
  try {
    return await RTCPeerConnection.generateCertificate(ALGORITHM);
  } catch (err) {
    console.warn("[meeting] this browser can't make a strong enough voice certificate:", err instanceof Error ? err.message : err);
    return null;
  }
}
