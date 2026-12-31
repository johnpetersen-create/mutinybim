# Opt-in Formal Verification Workflow

MutinyBIM provides an opt-in, manual GitHub Actions workflow (`.github/workflows/formal-verification.yml`) that runs repeatable formal verification tiers from [`packages/bim-formal`](../packages/bim-formal/README.md), pins every generated evidence packet with SHA-384 (plus optional FIPS 204 `ML-DSA-87` signing), verifies every digest, writes a Markdown run summary, and uploads the evidence bundle as a workflow artifact.

> **Scope:** These are opt-in developer verification checks. The workflow never runs on pull requests, pushes, merge queues, or schedules, never acts as a required check or release gate, and never constitutes a professional engineering seal or certification.

## Triggering the Workflow

The workflow triggers **only** on manual `workflow_dispatch`:

- **GitHub UI:** Open **Actions → Formal verification (opt-in) → Run workflow**, choose a branch/tag, pick `tier` and `strict_signing`, and start the run.
- **GitHub CLI:**

```bash
# Default quick tier with SHA-384 packet pinning
gh workflow run formal-verification.yml -f tier=quick -f strict_signing=false

# Review tier (includes replay determinism check)
gh workflow run formal-verification.yml -f tier=review -f strict_signing=false

# Full tier (includes pinned Alloy 6.2.0 / SAT4J checks + full bim-formal pilot suite)
gh workflow run formal-verification.yml -f tier=full -f strict_signing=false
```

## Workflow Inputs

| Input | Type | Default | Allowed values | Purpose |
| --- | --- | --- | --- | --- |
| `tier` | `choice` | `quick` | `quick`, `review`, `full` | Selects verification depth. |
| `strict_signing` | `boolean` | `false` | `true`, `false` | When `false`, always writes and verifies a SHA-384 packet pin and signs with `ML-DSA-87` only if both the runtime and signing key are available. When `true`, fails closed unless native `ML-DSA-87` signing succeeds. |

### Verification Tiers

| Tier | What it runs | Outputs attested |
| --- | --- | --- |
| `quick` | `run-tier.mjs --tier quick` (`report`, `attest`, `run-tier` tests + SHA-384 source pins in `run.json`) and `run-report-tests.mjs` | `report/evidence.json` + `report/evidence.attestation.json` |
| `review` | `run-tier.mjs --tier review` (`tool-tests`, `report-packet`, `report-readback`) plus `run-tier.mjs --replay` determinism verification | `report/evidence.json` + `report/evidence.attestation.json`, `replay/run.json` |
| `full` | Fetches the pinned Alloy `6.2.0` jar over HTTPS, verifies its published SHA-256 (`6b8c1cb5bc93bedfc7c61435c4e1ab6e688a242dc702a394628d9a9801edb78d`), runs `run-tier.mjs --tier deep`, and runs `packages/bim-formal/__tests__/node-tests.test.js` | `report/evidence.json` + `report/evidence.attestation.json` and `alloy/evidence.json` + `alloy/evidence.attestation.json` |

## Attestation & Cryptography Policy

Attestations follow [docs/CRYPTOGRAPHY.md](CRYPTOGRAPHY.md):

- **SHA-384 packet pin (always):** `packages/bim-formal/attest-run.mjs` calls `packages/bim-formal/attest.mjs` to recheck every artifact's SHA-256 digest and write a `mutinybim-verification-attestation/v2` file pinning the exact packet bytes by `sha384:<96 hex>` alongside the full Git `sourceRevision`.
- **Optional FIPS 204 `ML-DSA-87` signing:** Only `ml-dsa-87` through `SignatureEnvelope` is accepted. Native `ML-DSA-87` requires a Node.js runtime exposing OpenSSL 3.5+ ML-DSA support (for example Node 24.7+/26+) and a maintainer-supplied `ML-DSA-87` private key (`FORMAL_ATTESTATION_ML_DSA_87_PRIVATE_KEY` secret). On Node 22 or without a signing key:
  - `strict_signing=false` pins every packet by SHA-384 (`authenticity: "digest-only"`).
  - `strict_signing=true` fails closed rather than falling back to unsigned pinning or any non-approved algorithm.
- **No forbidden classical algorithms:** `attest-run.mjs` and `attest.mjs` reject `Ed25519`, `EdDSA`, `P-256` (`ES256`), `X25519`, `secp256k1`, and `RSA-2048`.

## Workflow Security Hardening

- Triggered exclusively via `workflow_dispatch` (zero automatic CI load on PRs or pushes).
- Top-level `permissions: { contents: read }` (least privilege, no write scopes).
- All actions (`actions/checkout`, `actions/setup-node`, `actions/upload-artifact`) pinned to full 40-character commit SHAs matching `.github/workflows/ifc-export-crosscheck.yml`, with `persist-credentials: false` on checkout.
- Inputs are passed via `env:` (never interpolated directly inside `run:` shell commands) and validated against explicit `case` allowlists.
- Explicit `timeout-minutes: 30`, bounded artifact `retention-days: 14`, and `if-no-files-found: error`.

## Downloading & Verifying Artifacts Locally

1. Download the uploaded artifact from the completed workflow run:

```bash
gh run download <run-id> -n formal-verification-<tier>-<run-id>-<attempt> -D ./formal-artifact
```

2. Verify the SHA-384 attestation pin (and every underlying artifact SHA-256) against the packet bytes:

```bash
node packages/bim-formal/attest.mjs check \
  ./formal-artifact/report/evidence.json \
  ./formal-artifact/report/evidence.attestation.json
```

For `full` runs, also verify the Alloy packet:

```bash
node packages/bim-formal/attest.mjs check \
  ./formal-artifact/alloy/evidence.json \
  ./formal-artifact/alloy/evidence.attestation.json
```

If the packet was signed with `ML-DSA-87`, pass your separately trusted public key PEM as the third argument to verify authenticity (`authenticity: "verified-with-provided-key"`):

```bash
node packages/bim-formal/attest.mjs check \
  ./formal-artifact/report/evidence.json \
  ./formal-artifact/report/evidence.attestation.json \
  /path/to/trusted-ml-dsa-87-public.pem
```

3. Optionally read back claim coverage or replay the run on a matching clean checkout:

```bash
node packages/bim-formal/report.mjs ./formal-artifact/report/evidence.json
unset NODE_OPTIONS
node packages/bim-formal/run-tier.mjs --replay ./formal-artifact/run.json --out /tmp/formal-replay
```

## Running the Same Flow Locally

On a clean tracked checkout, you can run the exact steps used by the `quick` tier locally:

```bash
unset NODE_OPTIONS
OUT="$(mktemp -d)/run"
node packages/bim-formal/run-tier.mjs --tier quick --out "$OUT"
node packages/bim-formal/run-report-tests.mjs --out "$OUT/report"
node packages/bim-formal/attest-run.mjs --dir "$OUT" --tier quick --strict-signing false --summary-out "$OUT/SUMMARY.md"
cat "$OUT/SUMMARY.md"
```
