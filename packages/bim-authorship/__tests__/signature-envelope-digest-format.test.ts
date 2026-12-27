/** @jest-environment node */
import { IdentityProviderRegistry, readSignatureEnvelope, writeSignatureEnvelope, type SignatureEnvelope } from "../src";

// Wire-format specimen only. It has neither a real signature nor any key data.
const specimen: SignatureEnvelope = {
  v: 1, alg: "ml-dsa-87", provider: "example.wire", keyId: "fixture-reference",
  signer: { provider: "example.wire", subject: "fixture-person", kind: "person" },
  payloadDigest: `sha512:${"c".repeat(128)}`, signature: "AA",
};

const supported = [["sha256", 64], ["sha384", 96], ["sha512", 128]] as const;

it.each(supported)("round-trips an exact %s content digest without changing the envelope version", (algorithm, size) => {
  const expected = { ...specimen, payloadDigest: `${algorithm}:${"a".repeat(size)}`, extensions: { "x-fixture": "unchanged" } };
  const encoded = writeSignatureEnvelope(expected);
  expect(encoded).toMatchObject({ v: 1, alg: "ml-dsa-87", payloadDigest: expected.payloadDigest, "x-fixture": "unchanged" });
  const read = readSignatureEnvelope(encoded);
  if (!read.ok) throw new Error(read.reason);
  expect(read.value).toEqual(expected);
  expect(writeSignatureEnvelope(read.value)).toEqual(encoded);
});

it.each([
  `sha256:${"a".repeat(63)}`, `sha384:${"a".repeat(95)}`, `sha512:${"a".repeat(129)}`,
  `sha512:${"A".repeat(128)}`, `sha1:${"a".repeat(40)}`, `md5:${"a".repeat(32)}`, "a".repeat(128),
])("rejects malformed or unsupported digests in the strict writer (%s)", (payloadDigest) => {
  expect(() => writeSignatureEnvelope({ ...specimen, payloadDigest })).toThrow(/complete sha256, sha384, or sha512 digest/);
});

it.each(supported.slice(1))("reading and writing %s format does not imply a verified signature", async (algorithm, size) => {
  const encoded = writeSignatureEnvelope({ ...specimen, payloadDigest: `${algorithm}:${"a".repeat(size)}` });
  const read = readSignatureEnvelope(encoded);
  if (!read.ok) throw new Error(read.reason);
  const emptyRegistry = new IdentityProviderRegistry();
  await expect(emptyRegistry.verifyEnvelope(read.value, new Uint8Array([0]))).resolves.toMatchObject({
    status: "unverifiable", reason: expect.stringContaining(algorithm),
  });
});

it("keeps an unknown digest on the tolerant read path without enabling it on writes", () => {
  const read = readSignatureEnvelope({ ...specimen, payloadDigest: "future-digest:ab" });
  if (!read.ok) throw new Error(read.reason);
  expect(read.value.payloadDigest).toBe("future-digest:ab");
  expect(() => writeSignatureEnvelope(read.value)).toThrow(/complete sha256, sha384, or sha512 digest/);
});
