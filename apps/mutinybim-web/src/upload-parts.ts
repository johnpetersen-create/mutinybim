// SPDX-License-Identifier: Apache-2.0
const chunkLimit = 2 * 1024 ** 2;

/** MCP values have a 400-character limit and each request must fit inside 4 MiB of JSON. */
export function decodeUploadParts(parts: Record<string, string>) {
  const count = Object.keys(parts).length;
  if (!count || count > Math.ceil(chunkLimit / 300)) return;
  let encoded = "";
  for (let i = 0; i < count; i++) {
    const part = parts["part" + i];
    if (!part || part.length > 400 || (i < count - 1 && part.length !== 400)) return;
    encoded += part;
  }
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.length > chunkLimit || bytes.toString("base64") !== encoded) return;
  return bytes;
}
