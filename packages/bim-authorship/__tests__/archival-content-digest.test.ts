import { webcrypto } from "node:crypto";
import { contentDigestOf, matchesContentDigest, parseContentDigest, parseDigest, payloadDigest } from "../src";

const subtle = webcrypto.subtle as unknown as SubtleCrypto;

test.each([
  ["sha256", "", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["sha256", "abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  ["sha384", "", "38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b"],
  ["sha384", "abc", "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7"],
  ["sha512", "", "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e"],
  ["sha512", "abc", "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"],
] as const)("%s known answer for %j", async (alg, input, hex) => {
  const pin = `${alg}:${hex}`;
  await expect(contentDigestOf(input, alg, subtle)).resolves.toBe(pin);
  await expect(matchesContentDigest(input, pin, subtle)).resolves.toBe(true);
  expect(parseContentDigest(pin)).toEqual({ alg, hex });
});

test("new archival pins default to SHA-512 without changing a historical payload pin", async () => {
  const input = new TextEncoder().encode("size: 5 µm");
  const historical = payloadDigest(input);
  await expect(contentDigestOf(input, undefined, subtle)).resolves.toBe(await contentDigestOf(input, "sha512", subtle));
  await expect(contentDigestOf(input, "sha256", null)).resolves.toBe(historical);
  await expect(matchesContentDigest(input, historical, null)).resolves.toBe(true);
  await expect(matchesContentDigest("size: 6 µm", historical, null)).resolves.toBe(false);
});

test("strong hashing snapshots only the selected byte window", async () => {
  const input = Buffer.from("XabcY");
  const pending = contentDigestOf(input.subarray(1, 4), "sha384", subtle);
  input.fill(0);
  await expect(pending).resolves.toBe(await contentDigestOf("abc", "sha384", subtle));
});

test("strict content pins refuse malformed or unavailable algorithms without weakening them", async () => {
  for (const digest of [`sha512:${"a".repeat(64)}`, `sha256:${"A".repeat(64)}`, `sha384:${"a".repeat(96)}\n`, `sha1:${"a".repeat(40)}`, "a".repeat(64)]) {
    expect(parseContentDigest(digest)).toBeNull();
    await expect(matchesContentDigest("abc", digest, null)).resolves.toBe(false);
  }
  expect(parseDigest(`future:${"a".repeat(64)}`)?.alg).toBe("future");
  const pin = await contentDigestOf("abc", "sha384", subtle);
  await expect(matchesContentDigest("abc", pin, null)).rejects.toThrow("cannot check a sha384");
  await expect(contentDigestOf("abc", "sha512", { digest: async () => new ArrayBuffer(32) })).rejects.toThrow("wrong length");
});
