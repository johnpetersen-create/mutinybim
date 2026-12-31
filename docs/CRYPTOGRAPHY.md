# MutinyBIM Cryptography & Post-Quantum Policy

> **Urgent Policy (December 2026):** Aligned with **NSA Cybersecurity Advisory
> PP-26-4956** (*Immediate Actions to Push Toward Post-Quantum*, Dec. 2026
> Ver. 1.0, EO 14412) and **CNSS Policy 15 (CNSA 2.0 / CNSA 1.0)**. Algorithms
> not approved in either CNSA 2.0 or CNSA 1.0 — specifically **`P-256` (`ES256`),
> `Ed25519` (`EdDSA`), `X25519`, `DSA`, and `RSA-2048`** — are **forbidden for
> new designs** and slated for immediate remediation across existing surfaces.

## Scope: Issued Record Drawings & Formal Deliverables Only

In real AEC practice, licensed professionals sign and seal **issued record
drawings, formal calculations, and signed engineering reports** — **never** a
live, editable BIM model and **never** Git commits or pull requests.

- **Professional signing / sealing:** Applies strictly to immutable issued
  record deliverables (issued PDF drawing sets, sealed calculation packages,
  and formal engineering reports).
- **Working BIM model records:** Authorship, provenance, and review records on
  the editable BIM model (`packages/bim-authorship/src/`, re-exported by the kernel) are internal
  design-history and QA attribution — not a PE seal on the model.
- **Git `Signed-off-by` (`git commit -s`):** Purely the Apache-2.0 Developer
  Certificate of Origin (DCO) contributor attestation — never an engineering
  stamp or professional sign-off.

---

## Mandatory Algorithm Rules (NSA PP-26-4956 / CNSA 2.0 & Interim CNSA 1.0)

| Purpose | CNSA 2.0 Target (Preferred) | Approved Interim Fallback (CNSA 1.0 — PKI/CA Roots & Legacy Hardware Only) | Forbidden for New Code (Neither CNSA 2.0 nor 1.0) |
| --- | --- | --- | --- |
| **Digital signatures** (issued record drawings, formal calc/report deliverables, key-log checkpoints) | **NIST FIPS 204 `ML-DSA-87`** (or `ML-DSA-65` / `SLH-DSA` where constrained; **LMS/XMSS** per NIST SP 800-208 for software/firmware signing) | **ECDSA `P-384` (`ES384`)** or **`RSA-3072+` ("RSA 3K")** only where pure PQC is not yet supported by browser/CA hardware, paired with server-side `ML-DSA-87` counter-signing | Standalone `Ed25519` (`EdDSA`), `ECDSA P-256` (`ES256`), `secp256k1`, `DSA`, `RSA-2048` |
| **Certificate Authorities & roots of trust** (Step 3 of PP-26-4956) | PQC-capable CAs issuing `ML-DSA-87` chains | Verify **`RSA 3K` (≥ 3072-bit)** or **`P-384`** as the minimum base root size when updating CA/TLS providers | `RSA-2048` (legacy-only exception), `P-256` roots |
| **TLS & key establishment** (Step 2 of PP-26-4956) | **TLS 1.3** with **NIST FIPS 203 `ML-KEM-1024`** or **IETF RFC 10024** PQ/T hybrid (`SecP384r1MLKEM1024` / `X25519MLKEM768`) | **ECDH `P-384`** / **DH ≥ 3072-bit** (remove weaker curves & deprecated DH groups) | Classical-only `X25519`, `P-256 ECDH`, `RSA-2048`, TLS < 1.2 |
| **Symmetric encryption & content hashing** (evidence anchors, deliverables, cost snapshots) | **`AES-256`** (FIPS 197); **`SHA-384` or `SHA-512`** (FIPS 180-4, algorithm-agile `<alg>:<hex>`) | `sha256` accepted for legacy content-addressed digests during transition | `md5`, `sha1`, unprefixed bare hashes |

---

## Codebase Inventory & Immediate Migration Status (PP-26-4956 Steps 1–6)

| Surface | File(s) | Current Algorithm | Status & Action |
| --- | --- | --- | --- |
| **Canonical hashing & digest parser** | `packages/bim-authorship/src/canonical.ts` | `contentDigestOf()` computes `sha256`, `sha384`, or `sha512` and defaults to `sha512` for new archival pins. `matchesContentDigest()` uses the pin’s recorded algorithm. | **Compatible.** `payloadDigest()` keeps the historical synchronous `sha256` envelope format. `parseDigest()` still reads arbitrary wire names without claiming they are supported. |
| **Evidence anchors, deliverables & cost pins** | `packages/bim-kernel/src/graph/document-evidence.ts`, `drawing/deliverable-matrix.ts`, `cost/reconciliation.ts` | Shared `CONTENT_DIGEST_RE` accepts SHA-256/384/512 pins. `resolvePinnedDocumentEvidence()` computes the recorded digest against host-authorized source bytes and checks the locator. | **Document evidence byte verification is algorithm-agile.** Historical callers can keep the synchronous SHA-256 opener. SHA-384/512 verification requires Web Crypto and has no SHA-256 fallback. Other pins accepting this syntax does not, by itself, verify their bytes. |
| **Export records** | `packages/bim-kernel/src/export/target-point.ts`, `packages/bim-mcp/src/scripts/export-files.ts`, `packages/bim-mcp/src/scripts/deferred-export.ts`, `packages/bim-mcp/src/local/export-files.ts` | `ExportArtifactRow.digest` writes `sha384:<hex>` (via synchronous `sha384Digest()`). MCP per-file export records (`ScriptExportedFile`, `ExportArtifactToPersist`, `exported_files[]`) dual-write `digest: "sha384:<hex>"` alongside legacy `sha256`; `exportFileDigest()` prefers `digest` and falls back to legacy `sha256` on older saved records (failing closed on malformed `digest`). Local export file names use the `sha384` digest prefix for new files. | **Transition step active (#3581).** New exports write `sha384:<hex>` in `digest` and retain legacy `sha256` for one transition release while existing `.sha256` readers migrate to `digest`. |
| **Signature envelope wire format** | `packages/bim-authorship/src/envelope.ts` | Open `alg` token, up to 65,536 base64url signature characters, and exact `sha256`/`sha384`/`sha512` digest formats | **Wire format accepts stronger digests.** This does not enable signers or grant acceptance. The identity registry still reports stronger payload digests as unverifiable until hashing and provider verification are migrated. Existing SHA-256 envelopes can still be read and written. |
| **Host key-log checkpoints** | `packages/bim-authorship/src/checkpoint.ts` | `CHECKPOINT_ALG = "ed25519"` *(not approved in CNSA 1.0 or 2.0)* | **HIGH PRIORITY MIGRATION:** Add native **FIPS 204 `ml-dsa-87`** (supported natively in Node 26 / OpenSSL 3.5+) checkpoint signing & verification and deprecate standalone `ed25519`. |
| **Browser passkey sign-off** | `packages/bim-authorship/src/webauthn.ts`, `packages/bim-editor/src/contracts/bim/signing/client.ts` | `webauthn-es256` (`COSE -7`, `P-256` — *not approved in CNSA 1.0 or 2.0*) | **HIGH PRIORITY MIGRATION:** Prefer **`ES384` (`COSE -35`, `P-384`)** where authenticator hardware supports it, pair passkey assertions with mandatory **server-side `ML-DSA-87` counter-signing / timestamped PQC envelopes** immediately, and adopt PQC WebAuthn algorithms as OS/browser support ships. |
| **Add-on bundle verification** | `docs/PACK-SDK.md`, `packages/bim-library/src/package/`, `packages/bim-library/src/registry/`, `packages/bim-authorship/src/ml-dsa.ts`, `packages/bim-cli/src/pack-sdk.ts` | `mutiny pack build` writes `sha512` content hashes (`sha384` and legacy `sha256` still read). `mutiny pack sign` signs with native **FIPS 204 `ml-dsa-87`** through `SignatureEnvelope`; `createMlDsa87Provider` and host publisher identity registries (`parsePublisherIdentityRegistry` / `resolvePublisherIdentity` / `createIdentityProvidersFromPublisherRegistry`) verify against pinned `ml-dsa-87` public keys with SHA-512 key ids. | **Migrated for new packages & verified publisher identity.** `verifyPackage`, `withPackageSignature`, `parsePublisherIdentityRegistry` and registry publish refuse signatures and keys in `FORBIDDEN_SIGNATURE_ALGORITHMS` (Ed25519, P-256 / ES256, RSA-2048 and the like). Host identity registries enforce explicit fail-closed publisher states (`verified`, `unverified`, `revoked`, `mismatch`) in `mutiny pack verify --identity-registry` and `mutiny pack search --identity-registry`. The envelope's `payloadDigest` and the registry's package digest stay `sha256`, since the identity registry checks only `sha256` payload digests today; the ML-DSA-87 signature itself covers the full canonical manifest bytes. |
| **As-built record sets** | `packages/bim-kernel/src/drawing/record-set.ts`, `record-set-format.ts`, `packages/bim-authorship/src/p384-interim.ts`, `packages/bim-script/src/kit-record-set.ts`, `packages/bim-devserver/src/drawing-sets.ts` | The manifest lists each sheet's `sha384` page fingerprint and its issued PDF's `sha512` (or `sha384`). `signRecordSet` signs the manifest's RFC 8785 canonical bytes with native **FIPS 204 `ml-dsa-87`** through `SignatureEnvelope`; `signRecordSetInterim` / `counterSignRecordSet` pair a CNSA 1.0 **`es384` (`P-384`)** primary signature with a mandatory server-side **`ml-dsa-87`** counter-signature; `verifyRecordSet` checks the PDFs and signature against trusted public keys and reports which mode was used. | **New work, CNSA 2.0 default with documented CNSA 1.0 interim fallback.** Direct signing refuses every algorithm other than `ml-dsa-87`, standalone `es384` without an `ml-dsa-87` counter-signature is refused, and agent signers are always refused. Signing applies strictly to the issued record set, never to the live model. `sha256`, `md5` and `sha1` PDF digests are refused. The envelope's `payloadDigest` stays `sha256` for the identity registry, as with add-on packages; the record digest shown on sheets and the deliverable matrix is `sha512`. Scripts never hold keys: signing is a human-only host step wired into Views & Sheets › Issue set. |
| **Render machine requests** | `packages/bim-mcp/src/render/service.ts`, `packages/bim-mcp/src/machine/signing.ts` | HMAC-SHA-384 over each request (method, path, time, time left, SHA-384 of the body) and each answer, under a shared secret of 32+ characters (with optional `MUTINYBIM_RENDER_SECRET_PREVIOUS` overlap during rotation) that never crosses the wire; compared with `timingSafeEqual` | **Compliant (CNSA 2.0 hash/MAC).** No public-key primitive is introduced. The transport is Fly's private network (provider-managed WireGuard), listed with the infrastructure row below. |
| **Script machine requests** | `packages/bim-mcp/src/machine/scripts.ts`, `packages/bim-mcp/src/machine/signing.ts` | HMAC-SHA-384 over each request (protocol name, method, path, time, SHA-384 of the body) and each answer (bound to the request's signature), under a shared secret of 32+ characters (with optional `MUTINYBIM_SCRIPT_SECRET_PREVIOUS` overlap during rotation) that never crosses the wire; compared with `timingSafeEqual`. The protocol name in each signed text keeps a render machine request from being taken as a script machine request under a shared secret. | **Compliant (CNSA 2.0 hash/MAC).** No public-key primitive is introduced. The transport is Fly's private network (provider-managed WireGuard), listed with the infrastructure row below. |
| **Project meeting voice** | `packages/bim-meetings/src/voice-cipher.ts`, `voice-lock.ts`, `certificate.ts`; keys from `packages/bim-sync/src/meetings/room.ts` | AES-256-GCM on every audio frame, with keys from HKDF-SHA-384. Underneath, the browser's own WebRTC encryption: RSA-3072 certificates, DTLS 1.3 with `X25519MLKEM768`, and `SRTP_AES128_CM_HMAC_SHA1_80`. | **Documented exception.** See [Project meeting voice](#exception-project-meeting-voice). Never send meeting voice without the AES-256-GCM layer. |
| **TLS, CAs & infrastructure** | Hosted deployment (`app.mutinybim.com`, sync servers, CI/CDN providers) | Provider-managed TLS/PKI | **PP-26-4956 Steps 2–5:** Enforce **TLS 1.3** with PQC / RFC 10024 hybrid key exchange, verify **`RSA 3K` (≥ 3072-bit) or `P-384`** CA roots with infrastructure providers, disable non-PQC weak curve defaults, and monitor for residual weak crypto (Step 6). |

---

## Exception: project meeting voice

Voice between people in a project meeting travels over WebRTC. The browser picks part of the encryption, and some of what it picks isn't approved above. This exception covers that voice and nothing else: not screen sharing, not the standalone meeting room, not other data.

- **What the browser uses.** Measured in Chromium 159 on 2026-12-24: DTLS 1.3, key exchange `X25519MLKEM768` (approved in the TLS row above: "IETF RFC 10024 PQ/T hybrid"), cipher `TLS_AES_128_GCM_SHA256`, and `SRTP_AES128_CM_HMAC_SHA1_80` for the audio. Not approved above: AES-128, and SHA-1 as the check on each audio packet. Firefox and Safari were not measured and may negotiate less. That is why this exception relies on our own layer below, which is the same in every browser, and not on what a browser picks.
- **Certificates.** RSA-3072 with SHA-256, the interim allowed above. Chromium refuses P-384 here. A browser that can't make one gets no voice, never its P-256 default.
- **Our own layer.** Every audio frame is encrypted with AES-256-GCM before the browser's encryption. The model server makes a random 256-bit key for the meeting. Each connection's key comes from it through HKDF-SHA-384, bound to the key's number and to an id that is never used twice. Replayed and altered frames are dropped. The key changes whenever someone leaves, is taken out or loses access. The old one is accepted for five more seconds.
- **No layer, no voice.** Voice stays off without that layer. Without a key, a worker or browser support, no audio is sent or played. The rest of the meeting works.
- **Guests.** It includes guests let in by the owner's link. Their names aren't verified. The model server gives them the meeting's key while they are in the meeting, and changes it when they leave. Without the encryption layer a guest has no voice, as for everyone else. Only Chromium was measured, as above, and screen sharing is still not covered.
- **Its limit.** The model server hands out the keys, so this keeps voice from relays and networks, not from that server.
- **Approval.** Approved by the repository owner on 2026-12-24. Review it once browsers choose an AES-256 SRTP profile and an AES-256 DTLS cipher.

---

## Rules for Contributors & Coding Agents

1. **Never add new standalone `Ed25519`, `P-256` (`ES256`), `X25519`, `DSA`, or `RSA-2048` primitives** anywhere in `packages/`, `services/`, or `apps/` — none of them are approved under CNSA 2.0 or CNSA 1.0.
2. **Default to CNSA 2.0 (`ML-DSA-87`, `ML-KEM-1024`, `SHA-384`/`SHA-512`, `AES-256`)** for all new signing, key-exchange, and archival integrity code; use **`P-384` / `RSA-3072+`** only as a documented CNSA 1.0 interim fallback for PKI/CA roots or browser/hardware endpoints that do not yet expose PQC.
3. **Always keep digests and signature algorithms agile:** validate `<alg>:<hex>` digests with `CONTENT_DIGEST_RE` / `parseDigest()` rather than hardcoding a single hash algorithm, and route all signatures through `SignatureEnvelope` so PQC algorithms (`ml-dsa-87`, `ml-dsa-65`, `slh-dsa-*`) work without schema changes.
4. **Treat `checkpoint.ts` (`ed25519`) and `webauthn.ts` (`ES256`) as active PQC remediation items**, not acceptable templates to copy for new features.
