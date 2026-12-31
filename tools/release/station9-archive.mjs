#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
//
// Reproducible versioned release archive builder and verifier for the public
// Station 9 benchmark (issue #2157, option (c)).
//
// Usage:
//   node tools/release/station9-archive.mjs --out-dir <dir> [--json]
//   node tools/release/station9-archive.mjs --verify <archive-or-dir> [--json]
//   node tools/release/station9-archive.mjs --check-unchanged [<manifest|dir|version>] [--out-dir <dir>] [--json]
//   node tools/release/station9-archive.mjs --print-version [--json]
//
// Produces a byte-reproducible POSIX USTAR .tar.gz archive, a machine-readable
// manifest JSON, and CNSA 2.0 SHA384SUMS alongside SHA256SUMS for compatibility
// with benchmarks/station-9/model/SHA256SUMS and tender-SHA256SUMS.txt.
//
// Keeps internal development artifacts strictly out of the archive:
//   - test-mutations.py
//   - heavy/
//   - station9-in-your-browser.ipynb
//   - tools/mutinybench
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { ROOT } from "./packages.mjs";

export const ARCHIVE_SCHEMA = 1;
export const BENCHMARK_ID = "station-9";
export const ARCHIVE_NAME = "mutinybim-station-9";
export const DUAL_LICENSE = "Apache-2.0 AND CC-BY-4.0";

export const ATTRIBUTION_LINE_SINGLE =
  "Station 9 benchmark, MutinyBIM contributors, CC BY 4.0. Modelled from City of Winnipeg tender 543-2022B; drawings and specifications by the City of Winnipeg and the design team of record named on the tender documents.";

export const ATTRIBUTION_BLOCK = [
  "Station 9 benchmark, MutinyBIM contributors, CC BY 4.0. Modelled from",
  "City of Winnipeg tender 543-2022B; drawings and specifications by the City",
  "of Winnipeg and the design team of record named on the tender documents.",
  "Modified from the original: <say what you changed>.",
].join("\n");

export const EXCLUDED_INTERNAL_ARTIFACTS = [
  "test-mutations.py",
  "heavy/",
  "station9-in-your-browser.ipynb",
  "tools/mutinybench",
];

const SHA384_DIGEST_RE = /^sha384:[0-9a-f]{96}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SHA384_HEX_RE = /^[0-9a-f]{96}$/;

export function sha384Hex(buf) {
  return createHash("sha384").update(buf).digest("hex");
}

export function sha384Digest(buf) {
  return `sha384:${sha384Hex(buf)}`;
}

export function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Deterministic contract version derived exclusively from answers.json and the
 * public model export bytes using SHA-384 (CNSA 2.0). Changes if and only if
 * the benchmark contract changes.
 */
export function computeContractVersion({ answersBytes, modelBytes, candidate }) {
  const safeCandidate = String(candidate ?? "").replace(/[^0-9A-Za-z._-]/g, "");
  if (!safeCandidate) {
    throw new Error("answers.json is missing a valid export.candidate");
  }
  const hash = createHash("sha384");
  hash.update("mutinybim-station-9-contract-v1\0");
  hash.update(`answers:${answersBytes.length}\0`);
  hash.update(answersBytes);
  hash.update("\0");
  hash.update(`model:${modelBytes.length}\0`);
  hash.update(modelBytes);
  const hex = hash.digest("hex");
  return {
    contractDigest: `sha384:${hex}`,
    version: `c${safeCandidate}-${hex.slice(0, 12)}`,
  };
}

/** True when a relative path names a forbidden internal development artifact. */
export function isExcludedInternalPath(relPath) {
  const normalized = String(relPath).replace(/\\/g, "/").replace(/^\/+/, "");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  const base = segments[segments.length - 1];
  if (base === "test-mutations.py" || base === "station9-in-your-browser.ipynb") return true;
  if (base.endsWith(".ipynb") || base.endsWith(".py")) return true;
  if (segments.includes("heavy")) return true;
  if (segments.some((seg) => seg.toLowerCase().includes("mutinybench"))) return true;
  return false;
}

function assertSafeRelativePath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new Error("Empty archive path");
  }
  if (relPath.includes("\0") || relPath.includes("\\") || relPath.startsWith("/")) {
    throw new Error(`Unsafe archive path: ${relPath}`);
  }
  const segments = relPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new Error(`Path traversal or empty segment in archive path: ${relPath}`);
  }
}

function parseChecksumFile(text, hexRe, label) {
  const entries = new Map();
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  for (const line of lines) {
    const match = /^([0-9a-f]+)\s+[* ]?(.+)$/.exec(line);
    if (!match || !hexRe.test(match[1])) {
      throw new Error(`Malformed line in ${label}: ${line}`);
    }
    const [, hex, file] = match;
    if (entries.has(file)) {
      throw new Error(`Duplicate entry in ${label}: ${file}`);
    }
    entries.set(file, hex);
  }
  return entries;
}

function formatChecksumLines(entries) {
  return `${entries.map(([hex, file]) => `${hex}  ${file}`).join("\n")}\n`;
}

function validateModelChecksums({ modelRelPath, modelBytes, answersDoc, modelSha256SumsText }) {
  const actualModelSha256 = sha256Hex(modelBytes);
  const expectedAnswerSha = answersDoc?.export?.sha256;
  if (typeof expectedAnswerSha !== "string" || !SHA256_HEX_RE.test(expectedAnswerSha)) {
    throw new Error("answers.json has missing or malformed export.sha256");
  }
  if (actualModelSha256 !== expectedAnswerSha) {
    throw new Error(
      `${modelRelPath} sha256 (${actualModelSha256}) does not match answers.json export.sha256 (${expectedAnswerSha})`,
    );
  }
  const modelBase = path.posix.basename(modelRelPath);
  const sums = parseChecksumFile(modelSha256SumsText, SHA256_HEX_RE, "model/SHA256SUMS");
  if (sums.get(modelBase) !== actualModelSha256) {
    throw new Error(`model/SHA256SUMS does not match ${modelBase} (${actualModelSha256})`);
  }
  const decompressedName = `${modelBase.replace(/\.gz$/, "")} (decompressed)`;
  if (sums.has(decompressedName)) {
    const decompressed = gunzipSync(modelBytes);
    const actualDecompressedSha256 = sha256Hex(decompressed);
    if (sums.get(decompressedName) !== actualDecompressedSha256) {
      throw new Error(`model/SHA256SUMS does not match decompressed ${modelBase}`);
    }
  }
}

function validateLicensesAndAttribution({ licenseText, licenseDataText, readmeText }) {
  const problems = [];
  if (!/Apache License/.test(licenseText) || !/Version 2\.0/.test(licenseText)) {
    problems.push("LICENSE does not contain the Apache License, Version 2.0 text");
  }
  if (!/CC BY 4\.0/.test(licenseDataText) || !/Creative Commons Attribution 4\.0/.test(licenseDataText)) {
    problems.push("LICENSE-DATA does not declare CC BY 4.0");
  }
  if (!/City of Winnipeg/.test(licenseDataText) || !/design team of record/.test(licenseDataText)) {
    problems.push("LICENSE-DATA is missing the City of Winnipeg and design team of record attribution");
  }
  if (readmeText !== undefined) {
    const collapsed = readmeText.replace(/\s+/g, " ");
    if (!collapsed.includes(ATTRIBUTION_LINE_SINGLE)) {
      problems.push("README.md is missing the exact attribution line for the City of Winnipeg and design team of record");
    }
    if (!readmeText.includes("Apache-2.0") || !readmeText.includes("CC BY 4.0")) {
      problems.push("README.md must state both Apache-2.0 and CC BY 4.0 licences");
    }
    if (!collapsed.includes("not an as-built record") && !collapsed.includes("not for construction")) {
      problems.push("README.md must state that the model is as issued for tender and not for construction");
    }
  }
  return problems;
}

/**
 * Generate the standalone README.md shipped inside the versioned release archive.
 * Carries the exact attribution line, limits, public-export disclosure, check
 * descriptions, exit codes, and standalone verification/execution instructions.
 */
export function renderStandaloneReadme({ version, contractDigest, answersDoc }) {
  const modelFile = answersDoc.export.file;
  const elementsCount = answersDoc.export.elements;
  const spacesCount = answersDoc.export.kinds?.space ?? 55;
  const candidate = answersDoc.export.candidate;
  const tenderPage = answersDoc.building?.tenderPage ?? "https://legacy.winnipeg.ca/matmgt/FolderContents.asp?FOLDER_NAME=543-2022_B&YEAR=2022";

  return `# Station 9 benchmark (release archive \`${version}\`)

A real building as an answer key. Station 9 is a two-storey, five-bay fire hall
from a public City of Winnipeg tender (543-2022B). It was modelled in MutinyBIM
from the tender drawings and specifications, and is published as open data.

- **Archive version:** \`${version}\` (candidate ${candidate})
- **Contract digest:** \`${contractDigest}\`
- **Licences:** \`${DUAL_LICENSE}\` (code: Apache-2.0 in \`LICENSE\`; data: CC BY 4.0 in \`LICENSE-DATA\`)

## Verify checksums

Verify the archive members before using the benchmark (CNSA 2.0 SHA-384 primary,
SHA-256 provided alongside for compatibility with \`model/SHA256SUMS\` and
\`tender-SHA256SUMS.txt\`):

\`\`\`bash
# Primary integrity check (SHA-384)
sha384sum -c SHA384SUMS          # macOS: shasum -a 384 -c SHA384SUMS

# Compatibility check (SHA-256)
sha256sum -c SHA256SUMS          # macOS: shasum -a 256 -c SHA256SUMS
(cd model && sha256sum -c SHA256SUMS)
\`\`\`

\`manifest.json\` lists every payload file with its byte size, \`sha384:<hex>\`
digest, compatibility \`sha256\`, licence, and role.

## Check your own result (\`--output\`)

\`run.mts --output <file>\` checks an envelope result file produced by any tool
against the pinned model (\`${modelFile}\`) and printed schedule answers
(\`answers.json\`), with **no external npm dependencies**:

\`\`\`bash
node run.mts --output envelope.json                          # Node.js >= 22.18
node --experimental-strip-types run.mts --output envelope.json  # Node.js 22.13–22.17
node run.mts --output envelope.json --json report.json
node run.mts --output envelope.json --ci
\`\`\`

Running \`run.mts\` without \`--output\` executes MutinyBIM's own engine and requires
a checkout of the MutinyBIM repository with \`npm ci\`.

The \`--output\` file must carry \`kinds\` (counts), a non-empty
\`boundaries.spaces\`, and an \`audit.openingGeometryIssues\` array. Every surface
category must be one of the engine's nine (\`exterior_wall\`, \`interior_wall\`,
\`air_wall\`, \`floor_ground\`, \`floor_interior\`, \`floor_exterior\`, \`roof\`,
\`ceiling\`, \`shading\`), and every element id a string. Areas and closure flux
must be finite numbers (not numeric strings), and \`watertight\` must be a
boolean. Each surface needs an id unique within its space, and an opening may
appear only once on a given surface (supported collinear-wall opening splits are
validated by \`opening-fragments.mts\`). A file that breaks any of these prints
\`OUTPUT INVALID\` and exits 1.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Every check passed, or failed exactly as recorded in \`answers.json\` |
| 1 | A check that should pass failed, or an \`--output\` file is malformed |
| 2 | A recorded known gap now passes: close it in \`answers.json\` |
| 3 | Setup error: export missing or sha256 mismatch, an unknown, repeated or valueless flag, \`answers.json\` unreadable or out of step with the runner's check registry, a tolerance that isn't a positive number, a report path that is an input, no check executed, or the engine threw |

## What each check proves (fast tier)

| Check | Proves | Expected value |
| --- | --- | --- |
| \`export.integrity\` | The model file is the one the answers were written for: sha256, element count (${elementsCount.toLocaleString("en-US")}), kind counts | \`answers.json\` → \`export\` |
| \`cross.spaces\` | Every model space (${spacesCount}) has exactly one boundary record, and the result's kind counts match the model | the model |
| \`cross.floors\` | Every space boundary has a floor surface | the model |
| \`cross.openings\` | Every envelope sub-surface points at an opening that exists in the model | the model |
| \`cross.issues\` | Every opening-geometry issue points at a real element | the model |
| \`bay.watertight\` | The apparatus bay (room 117) closes: watertight, closure flux about 0, floor and roof present | the model |
| \`bay.door-sizes\` | The bay doors carry the scheduled marks and 4,267 × 4,267 mm nominal size (5 distinct marks) | A101-R0, 3/A301-R1, spec 08 06 10 door schedule |
| \`bay.doors-in-envelope\` | All five bay doors reach the bay's exterior wall faces | D1117-A to D1117-E |
| \`bay.door-host-placement\` | Each of the five doors is on its saved exterior wall, with the right analytical parent and four vertices at the expected opening position | Pinned model wall axes, opening centres and bay level; published scheduled width and height |
| \`bay.net-wall-area\` | Bay exterior net wall area equals the fixed gross in \`answers.json\` less the five scheduled door areas (99.85 m²) | Pinned bay south edge and roof deck, door schedule sizes |
| \`m7.erv-airflow\` | ERV-1 and ERV-2 in the model carry M7.1's outdoor airflow (1,600 and 950 cfm) | M7.1-R0, ERV-1, ERV-2 |
| \`m7.erv-leaving-air\` | The psychrometrics ERV op reproduces M7.1's scheduled winter leaving-air temperature (12 °C, ±0.5 °C; skipped in \`--output\` mode) | M7.1-R0, ERV-1, ERV-2 |
| \`m7.load-table\` | Zone loads and heat-pump capacities against the M7.1 heat-pump schedule | M7.1-R0, HP-1 to HP-13 (\`TODO\`) |

**Known gaps:** None open.

## Verify the tender yourself

The answer key cites sheets you can check against the City's own files. Tender
documents are not included in this archive.

1. Open the City's bid page for 543-2022B: <${tenderPage}>. Download the 51 files, keeping the folder layout the checksum file shows (for example \`ADDENDUM_1/\`).
2. 48 of the file names contain a literal \`#\` (as in \`Addendum_#1\`). Write it as \`%23\` in links so browsers and \`curl\` do not truncate the URL.
3. From the folder that holds them, verify every file:

   \`\`\`bash
   sha256sum -c path/to/tender-SHA256SUMS.txt   # macOS: shasum -a 256 -c path/to/tender-SHA256SUMS.txt
   \`\`\`

## The public export

The export is the model as built, with these changes:

- Security devices: end-of-line security devices would be replaced by blank "device out of scope" plates in the same place. Candidate 44 has none, because its chain doesn't run the security step.
- Planned access devices are dropped: 13 parts, their 2 types, and one quantity question.
- Our Division 08 review notes and door hardware groups are removed. The door schedule's printed fields (mark, size, type, glazing) stay.
- Plan keynotes are kept. Door-schedule keynotes would be withheld only if their text concerns the security contract's devices or wiring. Candidate 44 carries none of the ones that needed that read.
- Internal file references are replaced by \`[internal ref]\`.
- Web links in free text are replaced by \`[external link removed]\`, except the tender's own page on \`legacy.winnipeg.ca\` (5 links, all in furnishing notes, cited vendor and wiki pages).

It was built from the tender as issued, not as built. It is not an as-built record,
and it is not for construction. Most elements record in their \`values\` whether a
value was observed, inferred or assumed: 5,215 of 6,417 (81 %).

## Limits

- The answers were read from the sheets by people and agents. M7.1's ERV header was read from the sheet's text layer, with columns matched by word position.
- The plan door marks (D1117-) and the schedule rows (D17-) are two mark series, associated by position.

## Licence and attribution

- **Data:** the model export, \`answers.json\` and the checksum files are licensed CC BY 4.0 (see \`LICENSE-DATA\`). Credit the City of Winnipeg and the design team of record.
- **Code:** \`run.mts\` and \`opening-fragments.mts\` are licensed Apache-2.0 (see \`LICENSE\`).
- **Tender documents:** not included and not covered. They are published by the City of Winnipeg on its bid page.

Attribution, when you use or share the data:

\`\`\`text
${ATTRIBUTION_BLOCK}
\`\`\`

CC BY 4.0 asks you to indicate if you made changes. Keep the "Modified" line
when you change the data, and drop it when you share it unchanged.
`;
}

// -----------------------------------------------------------------------------
// Deterministic POSIX USTAR .tar.gz writer & strict reader (zero dependencies)
// -----------------------------------------------------------------------------

function writeOctal(buf, offset, length, value) {
  const str = value.toString(8).padStart(length - 1, "0");
  if (str.length > length - 1) throw new Error(`Octal overflow for ${value} in ${length} bytes`);
  buf.write(`${str}\0`, offset, length, "ascii");
}

function splitTarPath(entryPath) {
  const bytes = Buffer.from(entryPath, "utf8");
  if (bytes.length <= 100) return { prefix: "", name: entryPath };
  if (bytes.length > 255) throw new Error(`Archive path exceeds POSIX USTAR 255-byte limit: ${entryPath}`);
  let splitIdx = entryPath.indexOf("/");
  while (splitIdx !== -1) {
    const prefix = entryPath.slice(0, splitIdx);
    const name = entryPath.slice(splitIdx + 1);
    if (Buffer.byteLength(prefix, "utf8") <= 155 && Buffer.byteLength(name, "utf8") <= 100) {
      return { prefix, name };
    }
    splitIdx = entryPath.indexOf("/", splitIdx + 1);
  }
  throw new Error(`Cannot split archive path into USTAR prefix/name: ${entryPath}`);
}

function createTarHeader({ entryPath, size, mode, typeflag }) {
  const header = Buffer.alloc(512, 0);
  const { prefix, name } = splitTarPath(entryPath);
  header.write(name, 0, 100, "utf8");
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0); // mtime = 0 (reproducible)
  header.fill(0x20, 148, 156); // checksum field spaces during calculation
  header.write(typeflag, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  writeOctal(header, 329, 8, 0);
  writeOctal(header, 337, 8, 0);
  if (prefix) header.write(prefix, 345, 155, "utf8");

  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i];
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

/**
 * Create a byte-reproducible POSIX USTAR .tar.gz from sorted relative paths.
 * Uses fixed mtime=0, uid/gid=0, uname/gname="", and gzip header mtime=0 / OS=Unix.
 */
export function createDeterministicTarGz(rootDir, filesMap) {
  assertSafeRelativePath(rootDir);
  const dirSet = new Set([rootDir]);
  const sortedPaths = [...filesMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const rel of sortedPaths) {
    assertSafeRelativePath(rel);
    let parent = path.posix.dirname(rel);
    while (parent && parent !== ".") {
      dirSet.add(`${rootDir}/${parent}`);
      parent = path.posix.dirname(parent);
    }
  }

  const chunks = [];
  const sortedDirs = [...dirSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const dir of sortedDirs) {
    chunks.push(createTarHeader({ entryPath: `${dir}/`, size: 0, mode: 0o755, typeflag: "5" }));
  }

  for (const rel of sortedPaths) {
    const content = filesMap.get(rel);
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    chunks.push(createTarHeader({ entryPath: `${rootDir}/${rel}`, size: data.length, mode: 0o644, typeflag: "0" }));
    chunks.push(data);
    const rem = data.length % 512;
    if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
  }

  // Two 512-byte zero blocks terminate a POSIX tar archive.
  chunks.push(Buffer.alloc(1024, 0));
  const tarBuffer = Buffer.concat(chunks);
  const gz = gzipSync(tarBuffer, { level: 9 });
  // Normalize RFC 1952 gzip header MTIME=0 and OS=3 (Unix) for cross-platform determinism.
  gz[4] = 0;
  gz[5] = 0;
  gz[6] = 0;
  gz[7] = 0;
  gz[9] = 3;
  return gz;
}

function readTarString(buf, offset, length) {
  const slice = buf.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? length : nul).toString("utf8");
}

function readTarOctal(buf, offset, length) {
  const raw = readTarString(buf, offset, length).trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error(`Invalid octal field in tar header: ${raw}`);
  return Number.parseInt(raw, 8);
}

/**
 * Strictly parse a POSIX USTAR .tar.gz buffer. Fails closed on header checksum
 * corruption, path traversal, symlinks/hardlinks, duplicate entries, or truncation.
 */
export function parseTarGz(gzBuffer) {
  let tar;
  try {
    tar = gunzipSync(gzBuffer);
  } catch (err) {
    throw new Error(`Archive is not a valid gzip stream: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (tar.length === 0 || tar.length % 512 !== 0) {
    throw new Error(`Corrupt tar stream length (${tar.length} bytes)`);
  }

  const files = new Map();
  const directories = new Set();
  let offset = 0;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) {
      break;
    }

    const expectedChecksum = readTarOctal(header, 148, 8);
    let computed = 0;
    for (let i = 0; i < 512; i += 1) {
      computed += i >= 148 && i < 156 ? 0x20 : header[i];
    }
    if (computed !== expectedChecksum) {
      throw new Error(`Tar header checksum mismatch at offset ${offset - 512}`);
    }

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const typeflag = String.fromCharCode(header[156]);
    const size = readTarOctal(header, 124, 12);

    if (typeflag === "5") {
      const cleanDir = fullName.replace(/\/+$/, "");
      assertSafeRelativePath(cleanDir);
      if (directories.has(cleanDir)) throw new Error(`Duplicate directory entry in archive: ${cleanDir}`);
      directories.add(cleanDir);
      if (size !== 0) throw new Error(`Directory entry ${cleanDir} has non-zero size (${size})`);
      continue;
    }

    if (typeflag !== "0" && typeflag !== "\0") {
      throw new Error(`Unsupported tar entry type "${typeflag}" for ${fullName}`);
    }

    assertSafeRelativePath(fullName);
    if (files.has(fullName)) throw new Error(`Duplicate file entry in archive: ${fullName}`);
    if (offset + size > tar.length) throw new Error(`Truncated tar entry for ${fullName}`);

    files.set(fullName, Buffer.from(tar.subarray(offset, offset + size)));
    const padded = Math.ceil(size / 512) * 512;
    offset += padded;
  }

  return { files, directories };
}

// -----------------------------------------------------------------------------
// Archive builder
// -----------------------------------------------------------------------------

export function prepareStation9Archive({ repoRoot = ROOT } = {}) {
  const benchDir = path.join(repoRoot, "benchmarks", "station-9");
  const rootLicensePath = path.join(repoRoot, "LICENSE");
  const answersPath = path.join(benchDir, "answers.json");
  const licenseDataPath = path.join(benchDir, "LICENSE-DATA");
  const modelSumsPath = path.join(benchDir, "model", "SHA256SUMS");
  const tenderSumsPath = path.join(benchDir, "tender-SHA256SUMS.txt");
  const runPath = path.join(benchDir, "run.mts");
  const fragmentsPath = path.join(benchDir, "opening-fragments.mts");

  const answersBytes = fs.readFileSync(answersPath);
  const answersDoc = JSON.parse(answersBytes.toString("utf8"));
  const modelRelPath = String(answersDoc?.export?.file ?? "").replace(/\\/g, "/");
  assertSafeRelativePath(modelRelPath);
  if (!modelRelPath.startsWith("model/")) {
    throw new Error(`Expected answers.json export.file under model/, got "${modelRelPath}"`);
  }

  const modelBytes = fs.readFileSync(path.join(benchDir, modelRelPath));
  const licenseBytes = fs.readFileSync(rootLicensePath);
  const licenseDataBytes = fs.readFileSync(licenseDataPath);
  const modelSumsBytes = fs.readFileSync(modelSumsPath);
  const tenderSumsBytes = fs.readFileSync(tenderSumsPath);
  const runBytes = fs.readFileSync(runPath);
  const fragmentsBytes = fs.readFileSync(fragmentsPath);

  validateModelChecksums({
    modelRelPath,
    modelBytes,
    answersDoc,
    modelSha256SumsText: modelSumsBytes.toString("utf8"),
  });

  const { contractDigest, version } = computeContractVersion({
    answersBytes,
    modelBytes,
    candidate: answersDoc.export.candidate,
  });

  const readmeText = renderStandaloneReadme({ version, contractDigest, answersDoc });
  const readmeBytes = Buffer.from(readmeText, "utf8");

  const licenseProblems = validateLicensesAndAttribution({
    licenseText: licenseBytes.toString("utf8"),
    licenseDataText: licenseDataBytes.toString("utf8"),
    readmeText,
  });
  if (licenseProblems.length > 0) {
    throw new Error(`Licence/attribution validation failed:\n  - ${licenseProblems.join("\n  - ")}`);
  }

  const payloadSpecs = [
    { path: "LICENSE", bytes: licenseBytes, license: "Apache-2.0", role: "license" },
    { path: "LICENSE-DATA", bytes: licenseDataBytes, license: "CC-BY-4.0", role: "license" },
    { path: "README.md", bytes: readmeBytes, license: DUAL_LICENSE, role: "documentation" },
    { path: "answers.json", bytes: answersBytes, license: "CC-BY-4.0", role: "answer-key" },
    { path: "model/SHA256SUMS", bytes: modelSumsBytes, license: "CC-BY-4.0", role: "checksums" },
    { path: modelRelPath, bytes: modelBytes, license: "CC-BY-4.0", role: "model" },
    { path: "opening-fragments.mts", bytes: fragmentsBytes, license: "Apache-2.0", role: "checker" },
    { path: "run.mts", bytes: runBytes, license: "Apache-2.0", role: "checker" },
    { path: "tender-SHA256SUMS.txt", bytes: tenderSumsBytes, license: "CC-BY-4.0", role: "checksums" },
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  for (const spec of payloadSpecs) {
    if (isExcludedInternalPath(spec.path)) {
      throw new Error(`Refusing to include excluded internal path: ${spec.path}`);
    }
  }

  const rootDir = `${ARCHIVE_NAME}-${version}`;
  const archiveFile = `${rootDir}.tar.gz`;
  const manifestFile = `${rootDir}.manifest.json`;

  const innerManifest = {
    schema: ARCHIVE_SCHEMA,
    benchmark: BENCHMARK_ID,
    name: ARCHIVE_NAME,
    version,
    candidate: String(answersDoc.export.candidate),
    rootDir,
    archiveFile,
    license: DUAL_LICENSE,
    licenses: {
      code: { spdx: "Apache-2.0", file: "LICENSE" },
      data: { spdx: "CC-BY-4.0", file: "LICENSE-DATA" },
    },
    attribution: ATTRIBUTION_LINE_SINGLE,
    contract: {
      digest: contractDigest,
      inputs: {
        answers: {
          path: "answers.json",
          bytes: answersBytes.length,
          digest: sha384Digest(answersBytes),
          sha256: sha256Hex(answersBytes),
        },
        model: {
          path: modelRelPath,
          bytes: modelBytes.length,
          digest: sha384Digest(modelBytes),
          sha256: sha256Hex(modelBytes),
        },
      },
    },
    excludedInternalArtifacts: [...EXCLUDED_INTERNAL_ARTIFACTS],
    files: payloadSpecs.map((spec) => ({
      path: spec.path,
      bytes: spec.bytes.length,
      digest: sha384Digest(spec.bytes),
      sha256: sha256Hex(spec.bytes),
      license: spec.license,
      role: spec.role,
    })),
  };

  const innerManifestBytes = Buffer.from(`${JSON.stringify(innerManifest, null, 2)}\n`, "utf8");

  const checksumSubjects = [
    ...payloadSpecs.map((spec) => ({ path: spec.path, bytes: spec.bytes })),
    { path: "manifest.json", bytes: innerManifestBytes },
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const innerSha384Sums = Buffer.from(
    formatChecksumLines(checksumSubjects.map((item) => [sha384Hex(item.bytes), item.path])),
    "utf8",
  );
  const innerSha256Sums = Buffer.from(
    formatChecksumLines(checksumSubjects.map((item) => [sha256Hex(item.bytes), item.path])),
    "utf8",
  );

  const archiveEntries = new Map();
  for (const spec of payloadSpecs) archiveEntries.set(spec.path, spec.bytes);
  archiveEntries.set("manifest.json", innerManifestBytes);
  archiveEntries.set("SHA384SUMS", innerSha384Sums);
  archiveEntries.set("SHA256SUMS", innerSha256Sums);

  const archiveBytes = createDeterministicTarGz(rootDir, archiveEntries);
  const archiveDigest = sha384Digest(archiveBytes);
  const archiveSha256 = sha256Hex(archiveBytes);

  const outerManifest = {
    ...innerManifest,
    archive: {
      file: archiveFile,
      bytes: archiveBytes.length,
      digest: archiveDigest,
      sha256: archiveSha256,
    },
  };
  const outerManifestBytes = Buffer.from(`${JSON.stringify(outerManifest, null, 2)}\n`, "utf8");

  const outerSubjects = [
    { file: manifestFile, bytes: outerManifestBytes },
    { file: archiveFile, bytes: archiveBytes },
  ].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

  const outerSha384Sums = Buffer.from(
    formatChecksumLines(outerSubjects.map((item) => [sha384Hex(item.bytes), item.file])),
    "utf8",
  );
  const outerSha256Sums = Buffer.from(
    formatChecksumLines(outerSubjects.map((item) => [sha256Hex(item.bytes), item.file])),
    "utf8",
  );

  return {
    version,
    contractDigest,
    rootDir,
    archiveFile,
    manifestFile,
    archiveBytes,
    archiveDigest,
    archiveSha256,
    innerManifest,
    outerManifest,
    outerManifestBytes,
    outerSha384Sums,
    outerSha256Sums,
  };
}

export function buildStation9Archive({ repoRoot = ROOT, outDir }) {
  if (!outDir) throw new Error("--out-dir is required");
  const prepared = prepareStation9Archive({ repoRoot });
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const archivePath = path.join(absOut, prepared.archiveFile);
  const manifestPath = path.join(absOut, prepared.manifestFile);
  const sha384Path = path.join(absOut, "SHA384SUMS");
  const sha256Path = path.join(absOut, "SHA256SUMS");

  fs.writeFileSync(archivePath, prepared.archiveBytes);
  fs.writeFileSync(manifestPath, prepared.outerManifestBytes);
  fs.writeFileSync(sha384Path, prepared.outerSha384Sums);
  fs.writeFileSync(sha256Path, prepared.outerSha256Sums);

  const verification = verifyStation9Archive(absOut);
  if (!verification.ok) {
    throw new Error(`Self-verification failed after build:\n  - ${verification.problems.join("\n  - ")}`);
  }

  return {
    version: prepared.version,
    contractDigest: prepared.contractDigest,
    outDir: absOut,
    archivePath,
    manifestPath,
    sha384SumsPath: sha384Path,
    sha256SumsPath: sha256Path,
    archiveBytes: prepared.archiveBytes.length,
    archiveDigest: prepared.archiveDigest,
    archiveSha256: prepared.archiveSha256,
    fileCount: prepared.innerManifest.files.length,
  };
}

// -----------------------------------------------------------------------------
// Strict fail-closed archive & directory verifier
// -----------------------------------------------------------------------------

function walkDirectoryFiles(rootDir, currentDir = rootDir, out = new Map()) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const abs = path.join(currentDir, entry.name);
    const rel = path.relative(rootDir, abs).split(path.sep).join("/");
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link inside archive directory: ${rel}`);
    }
    if (entry.isDirectory()) {
      if (isExcludedInternalPath(rel)) {
        throw new Error(`Excluded internal directory present: ${rel}`);
      }
      walkDirectoryFiles(rootDir, abs, out);
    } else if (entry.isFile()) {
      out.set(rel, fs.readFileSync(abs));
    } else {
      throw new Error(`Unsupported file type inside archive directory: ${rel}`);
    }
  }
  return out;
}

function verifyExtractedFilesMap(filesMap, expectedRootDir) {
  const problems = [];

  for (const rel of filesMap.keys()) {
    if (isExcludedInternalPath(rel)) {
      problems.push(`Excluded internal artifact found: ${rel}`);
    }
  }

  const manifestBuf = filesMap.get("manifest.json");
  if (!manifestBuf) {
    problems.push("Missing manifest.json");
    return { ok: false, problems };
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestBuf.toString("utf8"));
  } catch (err) {
    problems.push(`manifest.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, problems };
  }

  if (manifest?.schema !== ARCHIVE_SCHEMA) problems.push(`Unexpected manifest schema: ${String(manifest?.schema)}`);
  if (manifest?.benchmark !== BENCHMARK_ID) problems.push(`Unexpected manifest benchmark: ${String(manifest?.benchmark)}`);
  if (manifest?.name !== ARCHIVE_NAME) problems.push(`Unexpected manifest name: ${String(manifest?.name)}`);
  if (manifest?.license !== DUAL_LICENSE) {
    problems.push(`Manifest license must be "${DUAL_LICENSE}", got ${JSON.stringify(manifest?.license)}`);
  }
  if (manifest?.licenses?.code?.spdx !== "Apache-2.0" || manifest?.licenses?.code?.file !== "LICENSE") {
    problems.push("Manifest licenses.code must declare Apache-2.0 in LICENSE");
  }
  if (manifest?.licenses?.data?.spdx !== "CC-BY-4.0" || manifest?.licenses?.data?.file !== "LICENSE-DATA") {
    problems.push("Manifest licenses.data must declare CC-BY-4.0 in LICENSE-DATA");
  }
  if (manifest?.attribution !== ATTRIBUTION_LINE_SINGLE) {
    problems.push("Manifest attribution line does not match the City of Winnipeg and design team of record text");
  }
  if (expectedRootDir && manifest?.rootDir !== expectedRootDir) {
    problems.push(`Archive root directory "${expectedRootDir}" does not match manifest.rootDir "${String(manifest?.rootDir)}"`);
  }

  const manifestFiles = Array.isArray(manifest?.files) ? manifest.files : null;
  if (!manifestFiles || manifestFiles.length === 0) {
    problems.push("Manifest files list is missing or empty");
    return { ok: false, problems };
  }

  const requiredPaths = [
    "LICENSE",
    "LICENSE-DATA",
    "README.md",
    "answers.json",
    "model/SHA256SUMS",
    "opening-fragments.mts",
    "run.mts",
    "tender-SHA256SUMS.txt",
  ];
  const manifestByPath = new Map();
  for (const row of manifestFiles) {
    if (!row || typeof row.path !== "string") {
      problems.push("Manifest contains a file entry without a path");
      continue;
    }
    try {
      assertSafeRelativePath(row.path);
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
      continue;
    }
    if (isExcludedInternalPath(row.path)) {
      problems.push(`Manifest lists excluded internal artifact: ${row.path}`);
    }
    if (manifestByPath.has(row.path)) {
      problems.push(`Duplicate path in manifest.files: ${row.path}`);
    }
    manifestByPath.set(row.path, row);
  }

  for (const req of requiredPaths) {
    if (!manifestByPath.has(req)) problems.push(`Required file missing from manifest: ${req}`);
    if (!filesMap.has(req)) problems.push(`Required file missing from archive: ${req}`);
  }

  // Every file in the archive must be accounted for in manifest.files or be manifest.json / SHA384SUMS / SHA256SUMS.
  const controlFiles = new Set(["manifest.json", "SHA384SUMS", "SHA256SUMS"]);
  for (const rel of filesMap.keys()) {
    if (!manifestByPath.has(rel) && !controlFiles.has(rel)) {
      problems.push(`Unexpected unlisted file in archive: ${rel}`);
    }
  }

  // Verify every manifest entry's byte size, SHA-384 digest, and SHA-256 compatibility digest.
  for (const [rel, row] of manifestByPath.entries()) {
    const buf = filesMap.get(rel);
    if (!buf) {
      problems.push(`File listed in manifest is missing from archive: ${rel}`);
      continue;
    }
    if (typeof row.bytes !== "number" || buf.length !== row.bytes) {
      problems.push(`Byte size mismatch for ${rel}: expected ${String(row.bytes)}, got ${buf.length}`);
    }
    if (typeof row.digest !== "string" || !SHA384_DIGEST_RE.test(row.digest)) {
      problems.push(`Malformed SHA-384 digest in manifest for ${rel}: ${String(row.digest)}`);
    } else {
      const actualDigest = sha384Digest(buf);
      if (actualDigest !== row.digest) {
        problems.push(`SHA-384 mismatch for ${rel}: expected ${row.digest}, got ${actualDigest}`);
      }
    }
    if (typeof row.sha256 !== "string" || !SHA256_HEX_RE.test(row.sha256)) {
      problems.push(`Malformed SHA-256 digest in manifest for ${rel}: ${String(row.sha256)}`);
    } else {
      const actualSha256 = sha256Hex(buf);
      if (actualSha256 !== row.sha256) {
        problems.push(`SHA-256 mismatch for ${rel}: expected ${row.sha256}, got ${actualSha256}`);
      }
    }
  }

  // Verify inner SHA384SUMS and SHA256SUMS cover every payload file plus manifest.json.
  const expectedChecksumPaths = [...manifestByPath.keys(), "manifest.json"].sort();
  for (const [sumsFile, hexRe, hashFn] of [
    ["SHA384SUMS", SHA384_HEX_RE, sha384Hex],
    ["SHA256SUMS", SHA256_HEX_RE, sha256Hex],
  ]) {
    const sumsBuf = filesMap.get(sumsFile);
    if (!sumsBuf) {
      problems.push(`Missing ${sumsFile}`);
      continue;
    }
    try {
      const parsed = parseChecksumFile(sumsBuf.toString("utf8"), hexRe, sumsFile);
      const parsedKeys = [...parsed.keys()].sort();
      if (JSON.stringify(parsedKeys) !== JSON.stringify(expectedChecksumPaths)) {
        problems.push(`${sumsFile} file list does not match manifest files + manifest.json`);
      }
      for (const [file, expectedHex] of parsed.entries()) {
        const buf = filesMap.get(file);
        if (!buf) {
          problems.push(`${sumsFile} references missing file: ${file}`);
          continue;
        }
        const actualHex = hashFn(buf);
        if (actualHex !== expectedHex) {
          problems.push(`${sumsFile} digest mismatch for ${file}: expected ${expectedHex}, got ${actualHex}`);
        }
      }
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }

  // Verify licences and attribution text.
  const licenseBuf = filesMap.get("LICENSE");
  const licenseDataBuf = filesMap.get("LICENSE-DATA");
  const readmeBuf = filesMap.get("README.md");
  if (licenseBuf && licenseDataBuf && readmeBuf) {
    problems.push(
      ...validateLicensesAndAttribution({
        licenseText: licenseBuf.toString("utf8"),
        licenseDataText: licenseDataBuf.toString("utf8"),
        readmeText: readmeBuf.toString("utf8"),
      }),
    );
  }

  // Verify answers.json, model export, model/SHA256SUMS, and deterministic contract version.
  const answersBuf = filesMap.get("answers.json");
  const modelSumsBuf = filesMap.get("model/SHA256SUMS");
  if (answersBuf && modelSumsBuf) {
    try {
      const answersDoc = JSON.parse(answersBuf.toString("utf8"));
      const modelRelPath = String(answersDoc?.export?.file ?? "");
      assertSafeRelativePath(modelRelPath);
      const modelBuf = filesMap.get(modelRelPath);
      if (!modelBuf) {
        problems.push(`Model export referenced by answers.json is missing: ${modelRelPath}`);
      } else {
        validateModelChecksums({
          modelRelPath,
          modelBytes: modelBuf,
          answersDoc,
          modelSha256SumsText: modelSumsBuf.toString("utf8"),
        });
        const recomputed = computeContractVersion({
          answersBytes: answersBuf,
          modelBytes: modelBuf,
          candidate: answersDoc.export.candidate,
        });
        if (manifest?.contract?.digest !== recomputed.contractDigest) {
          problems.push(
            `Manifest contract.digest (${String(manifest?.contract?.digest)}) does not match recomputed ${recomputed.contractDigest}`,
          );
        }
        if (manifest?.version !== recomputed.version) {
          problems.push(
            `Manifest version (${String(manifest?.version)}) does not match recomputed ${recomputed.version}`,
          );
        }
      }
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    version: manifest?.version ?? null,
    contractDigest: manifest?.contract?.digest ?? null,
    license: manifest?.license ?? null,
    fileCount: manifestFiles.length,
  };
}

function verifyTarGzBuffer(gzBuffer, label) {
  let parsed;
  try {
    parsed = parseTarGz(gzBuffer);
  } catch (err) {
    return { ok: false, problems: [`${label}: ${err instanceof Error ? err.message : String(err)}`] };
  }
  if (parsed.files.size === 0) {
    return { ok: false, problems: [`${label}: archive contains no files`] };
  }

  const rootDirs = new Set();
  const stripped = new Map();
  for (const [fullPath, buf] of parsed.files.entries()) {
    const slash = fullPath.indexOf("/");
    if (slash === -1) {
      return { ok: false, problems: [`${label}: file outside top-level directory: ${fullPath}`] };
    }
    const root = fullPath.slice(0, slash);
    const rel = fullPath.slice(slash + 1);
    rootDirs.add(root);
    stripped.set(rel, buf);
  }
  for (const dir of parsed.directories) {
    const root = dir.split("/")[0];
    rootDirs.add(root);
    const rel = dir.includes("/") ? dir.slice(dir.indexOf("/") + 1) : "";
    if (rel && isExcludedInternalPath(rel)) {
      return { ok: false, problems: [`${label}: excluded internal directory present: ${rel}`] };
    }
  }
  if (rootDirs.size !== 1) {
    return { ok: false, problems: [`${label}: expected exactly one top-level directory, found ${[...rootDirs].join(", ")}`] };
  }
  const [rootDir] = [...rootDirs];
  const inner = verifyExtractedFilesMap(stripped, rootDir);
  return {
    ...inner,
    archiveDigest: sha384Digest(gzBuffer),
    archiveSha256: sha256Hex(gzBuffer),
    archiveBytes: gzBuffer.length,
    rootDir,
  };
}

/**
 * Verify a Station 9 release archive (.tar.gz), a release output directory
 * (containing .tar.gz, .manifest.json, SHA384SUMS, SHA256SUMS), or an extracted
 * archive directory (containing manifest.json, LICENSE, LICENSE-DATA, ...).
 */
export function verifyStation9Archive(targetPath) {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) {
    return { ok: false, target: abs, mode: "missing", problems: [`Target does not exist: ${abs}`] };
  }

  const stat = fs.lstatSync(abs);
  if (stat.isFile()) {
    const gz = fs.readFileSync(abs);
    const res = verifyTarGzBuffer(gz, path.basename(abs));
    return { ...res, target: abs, mode: "archive" };
  }

  if (!stat.isDirectory()) {
    return { ok: false, target: abs, mode: "unsupported", problems: [`Target is neither a file nor a directory: ${abs}`] };
  }

  const entries = fs.readdirSync(abs).sort();
  const tarFiles = entries.filter((f) => f.startsWith(`${ARCHIVE_NAME}-`) && f.endsWith(".tar.gz"));

  // Mode 1: Release output directory (--out-dir).
  if (tarFiles.length > 0) {
    const problems = [];
    if (tarFiles.length !== 1) {
      problems.push(`Expected 1 Station 9 .tar.gz archive in ${abs}, found ${tarFiles.length}: ${tarFiles.join(", ")}`);
      return { ok: false, target: abs, mode: "release-dir", problems };
    }
    const archiveFile = tarFiles[0];
    const archivePath = path.join(abs, archiveFile);
    const gzBuffer = fs.readFileSync(archivePath);
    const archiveResult = verifyTarGzBuffer(gzBuffer, archiveFile);
    problems.push(...archiveResult.problems);

    const manifestFile = `${archiveFile.replace(/\.tar\.gz$/, "")}.manifest.json`;
    const manifestPath = path.join(abs, manifestFile);
    if (!fs.existsSync(manifestPath)) {
      problems.push(`Missing release manifest: ${manifestFile}`);
    } else {
      try {
        const outerManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        if (outerManifest?.archive?.file !== archiveFile) {
          problems.push(`Outer manifest archive.file (${String(outerManifest?.archive?.file)}) does not match ${archiveFile}`);
        }
        if (outerManifest?.archive?.bytes !== gzBuffer.length) {
          problems.push(`Outer manifest archive.bytes (${String(outerManifest?.archive?.bytes)}) does not match ${gzBuffer.length}`);
        }
        if (outerManifest?.archive?.digest !== sha384Digest(gzBuffer)) {
          problems.push(`Outer manifest archive.digest does not match ${archiveFile} SHA-384`);
        }
        if (outerManifest?.archive?.sha256 !== sha256Hex(gzBuffer)) {
          problems.push(`Outer manifest archive.sha256 does not match ${archiveFile} SHA-256`);
        }
        if (archiveResult.version && outerManifest?.version !== archiveResult.version) {
          problems.push(`Outer manifest version (${String(outerManifest?.version)}) differs from inner archive (${archiveResult.version})`);
        }
      } catch (err) {
        problems.push(`Invalid outer manifest JSON (${manifestFile}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const expectedOuterFiles = [archiveFile, manifestFile].sort();
    for (const [sumsFile, hexRe, hashFn] of [
      ["SHA384SUMS", SHA384_HEX_RE, sha384Hex],
      ["SHA256SUMS", SHA256_HEX_RE, sha256Hex],
    ]) {
      const sumsPath = path.join(abs, sumsFile);
      if (!fs.existsSync(sumsPath)) {
        problems.push(`Missing release ${sumsFile}`);
        continue;
      }
      try {
        const parsed = parseChecksumFile(fs.readFileSync(sumsPath, "utf8"), hexRe, sumsFile);
        if (JSON.stringify([...parsed.keys()].sort()) !== JSON.stringify(expectedOuterFiles)) {
          problems.push(`Release ${sumsFile} entries do not match [${expectedOuterFiles.join(", ")}]`);
        }
        for (const [file, expectedHex] of parsed.entries()) {
          const full = path.join(abs, file);
          if (!fs.existsSync(full)) {
            problems.push(`Release ${sumsFile} references missing file: ${file}`);
            continue;
          }
          const actualHex = hashFn(fs.readFileSync(full));
          if (actualHex !== expectedHex) {
            problems.push(`Release ${sumsFile} digest mismatch for ${file}`);
          }
        }
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
      }
    }

    return {
      ok: problems.length === 0,
      target: abs,
      mode: "release-dir",
      version: archiveResult.version ?? null,
      contractDigest: archiveResult.contractDigest ?? null,
      license: archiveResult.license ?? null,
      archiveFile,
      archiveDigest: archiveResult.archiveDigest ?? null,
      archiveSha256: archiveResult.archiveSha256 ?? null,
      archiveBytes: archiveResult.archiveBytes ?? null,
      fileCount: archiveResult.fileCount ?? 0,
      problems,
    };
  }

  // Mode 2: Extracted archive directory.
  try {
    const filesMap = walkDirectoryFiles(abs);
    const res = verifyExtractedFilesMap(filesMap, null);
    return { ...res, target: abs, mode: "extracted-dir" };
  } catch (err) {
    return {
      ok: false,
      target: abs,
      mode: "extracted-dir",
      problems: [err instanceof Error ? err.message : String(err)],
    };
  }
}

// -----------------------------------------------------------------------------
// Unchanged / reproducibility check
// -----------------------------------------------------------------------------

export function checkStation9Unchanged({ repoRoot = ROOT, target }) {
  const prepared = prepareStation9Archive({ repoRoot });
  if (!target) {
    throw new Error("--check-unchanged requires a manifest file, output directory, or expected version string");
  }

  // Case 1: plain version string (e.g. "c44-abcdef012345").
  if (!fs.existsSync(target) && /^c[0-9A-Za-z._-]+-[0-9a-f]{12}$/.test(target)) {
    const unchanged = target === prepared.version;
    return {
      unchanged,
      mode: "version",
      expectedVersion: target,
      currentVersion: prepared.version,
      contractDigest: prepared.contractDigest,
      reason: unchanged ? "Contract version unchanged" : `Contract version changed: ${target} -> ${prepared.version}`,
    };
  }

  const abs = path.resolve(target);
  if (!fs.existsSync(abs)) {
    return {
      unchanged: false,
      mode: "missing",
      currentVersion: prepared.version,
      contractDigest: prepared.contractDigest,
      reason: `Target does not exist: ${abs}`,
    };
  }

  const stat = fs.lstatSync(abs);
  if (stat.isFile() && abs.endsWith(".json")) {
    const prev = JSON.parse(fs.readFileSync(abs, "utf8"));
    const sameVersion = prev?.version === prepared.version;
    const sameContract = prev?.contract?.digest === prepared.contractDigest;
    const unchanged = sameVersion && sameContract;
    return {
      unchanged,
      mode: "manifest",
      previousVersion: prev?.version ?? null,
      currentVersion: prepared.version,
      previousContractDigest: prev?.contract?.digest ?? null,
      contractDigest: prepared.contractDigest,
      reason: unchanged
        ? "Benchmark contract is unchanged"
        : `Benchmark contract changed: ${String(prev?.version)} -> ${prepared.version}`,
    };
  }

  // Directory or .tar.gz: verify full integrity AND exact byte-for-byte archive digest match.
  const verified = verifyStation9Archive(abs);
  if (!verified.ok) {
    return {
      unchanged: false,
      mode: verified.mode,
      currentVersion: prepared.version,
      contractDigest: prepared.contractDigest,
      reason: `Existing output failed verification: ${verified.problems.join("; ")}`,
      problems: verified.problems,
    };
  }

  const sameVersion = verified.version === prepared.version;
  const sameContract = verified.contractDigest === prepared.contractDigest;
  const sameArchive = verified.archiveDigest ? verified.archiveDigest === prepared.archiveDigest : true;
  const unchanged = sameVersion && sameContract && sameArchive;
  return {
    unchanged,
    mode: verified.mode,
    currentVersion: prepared.version,
    contractDigest: prepared.contractDigest,
    archiveDigest: prepared.archiveDigest,
    reason: unchanged
      ? "Archive matches current Station 9 inputs byte-for-byte"
      : `Archive differs from current Station 9 inputs (existing ${String(verified.version)}, current ${prepared.version})`,
  };
}

// -----------------------------------------------------------------------------
// CLI entrypoint
// -----------------------------------------------------------------------------

function parseCliArgs(argv) {
  const VALUE_FLAGS = new Set(["--out-dir", "--verify", "--repo-root"]);
  const BOOL_FLAGS = new Set(["--json", "--print-version", "--help", "-h"]);
  const flags = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--check-unchanged") {
      if ("--check-unchanged" in flags) throw new Error("--check-unchanged given twice");
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags["--check-unchanged"] = next;
        i += 1;
      } else {
        flags["--check-unchanged"] = true;
      }
      continue;
    }
    if (token in flags) throw new Error(`${token} given twice`);
    if (BOOL_FLAGS.has(token)) {
      flags[token] = true;
      continue;
    }
    if (!VALUE_FLAGS.has(token)) {
      throw new Error(`Unknown argument "${token}"`);
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${token} requires a value`);
    }
    flags[token] = value;
    i += 1;
  }
  return flags;
}

function usageText() {
  return [
    "Usage:",
    "  node tools/release/station9-archive.mjs --out-dir <dir> [--json]",
    "  node tools/release/station9-archive.mjs --verify <archive-or-dir> [--json]",
    "  node tools/release/station9-archive.mjs --check-unchanged [<manifest|dir|version>] [--out-dir <dir>] [--json]",
    "  node tools/release/station9-archive.mjs --print-version [--json]",
  ].join("\n");
}

function runCli(argv = process.argv.slice(2)) {
  const flags = parseCliArgs(argv);
  const json = flags["--json"] === true;
  const repoRoot = typeof flags["--repo-root"] === "string" ? path.resolve(flags["--repo-root"]) : ROOT;

  if (flags["--help"] || flags["-h"]) {
    console.log(usageText());
    return 0;
  }

  const modes = [
    flags["--print-version"] ? "print-version" : null,
    flags["--verify"] ? "verify" : null,
    flags["--check-unchanged"] ? "check-unchanged" : null,
  ].filter(Boolean);

  if (modes.length > 1) {
    throw new Error(`Conflicting modes: ${modes.join(", ")}`);
  }

  if (flags["--print-version"]) {
    const prepared = prepareStation9Archive({ repoRoot });
    if (json) {
      console.log(
        JSON.stringify(
          {
            version: prepared.version,
            contractDigest: prepared.contractDigest,
            archiveFile: prepared.archiveFile,
            license: DUAL_LICENSE,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(prepared.version);
    }
    return 0;
  }

  if (flags["--verify"]) {
    const result = verifyStation9Archive(flags["--verify"]);
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      console.log(
        `[station9-archive] OK (${result.mode}) version=${result.version} license="${result.license}" files=${result.fileCount}${result.archiveDigest ? ` archive=${result.archiveDigest}` : ""}`,
      );
    } else {
      console.error(`[station9-archive] VERIFY FAILED (${result.target}):`);
      for (const p of result.problems) console.error(`  - ${p}`);
    }
    return result.ok ? 0 : 1;
  }

  if (flags["--check-unchanged"]) {
    const target = typeof flags["--check-unchanged"] === "string" ? flags["--check-unchanged"] : flags["--out-dir"];
    if (!target) {
      throw new Error("--check-unchanged requires a target path/version or --out-dir <dir>");
    }
    const result = checkStation9Unchanged({ repoRoot, target });
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`[station9-archive] ${result.unchanged ? "UNCHANGED" : "CHANGED"}: ${result.reason} (${result.currentVersion})`);
    }
    return result.unchanged ? 0 : 1;
  }

  if (!flags["--out-dir"]) {
    console.error(usageText());
    return 2;
  }

  const built = buildStation9Archive({ repoRoot, outDir: flags["--out-dir"] });
  if (json) {
    console.log(JSON.stringify(built, null, 2));
  } else {
    console.log(
      `[station9-archive] built ${path.basename(built.archivePath)} (${built.archiveBytes} bytes, ${built.archiveDigest}) in ${built.outDir}`,
    );
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runCli();
  } catch (err) {
    console.error(`[station9-archive] error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
