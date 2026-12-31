# Releasing MutinyBIM

Every package under `packages/` and the model server (`services/bim-authority`)
share one version and are released together.

Every merge to `main` whose CI passes is a release. The Release workflow
(`.github/workflows/release.yml`) tags that commit `v<version>` and opens a
GitHub Release with generated notes; nobody tags by hand.

- **The version** is one patch above the newest `v*` tag. For a minor or
  major release, run `npm run release:version -- <version>` (for example
  `0.3.0`) in the pull request: it sets the version on every package and in
  both lockfiles, and the merge releases that version. The manifests in git
  keep the version last set by hand; the tag is each release's version.
- **A commit is released once.** A rerun on a tagged commit does nothing, and
  a commit that is not on `main` is refused.
- **By hand**, a maintainer may still push a tag `v<version>` on `main`, or run
  the workflow (Actions → Release → Run workflow) on a commit.

What a release may change in the script kit and the sync protocol, and how a
breaking change is announced, is in [Compatibility](COMPATIBILITY.md).

Publishing is a switch: the repository variable `MUTINYBIM_PUBLISH`
(Settings → Secrets and variables → Actions → Variables). Until it is `true`
a release is the tag and the GitHub Release only. When it is `true` the
workflow also publishes, with only its own short-lived token:

- the `@permitzip/bim-*` packages and `@permitzip/bim-authority` to GitHub
  Packages (`https://npm.pkg.github.com`);
- the model server image `ghcr.io/permitzip/mutinybim-authority:v<version>`;
- the headless CLI and core MCP image `ghcr.io/permitzip/mutinybim-headless:v<version>`
  (verified with `mutiny examples`, `mutiny check`, an example on the Showcase,
  and a live `mutiny mcp` stdio check before publishing; see
  [Headless image and CI recipe](HEADLESS-CI.md)).

All of them carry GitHub build attestations once the repository is public:
`gh attestation verify <file or oci://image> --repo permitzip/mutinybim`.
A rerun skips versions that are already published, and a failed publish tags
nothing, so the next run tries the same version again.

## Installing the packages

GitHub Packages serves npm packages to signed-in users only, even public ones.
Point the `@permitzip` scope at it and use a GitHub token with `read:packages`:

```ini
@permitzip:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

The packages ship TypeScript source (`exports` point at `src/*.ts`). Bundle
them with a TypeScript-aware tool (Next.js `transpilePackages`, esbuild, Vite,
`tsx`).

The image pulls without signing in once the repository is public (packages the
workflow creates inherit the repository's visibility; check Package settings →
visibility after the first release).

## Station 9 benchmark release archive

The public Station 9 benchmark (`benchmarks/station-9`) can be packaged as a
standalone, versioned `.tar.gz` release archive that anyone can download
without signing in to GitHub Packages or cloning the monorepo:

```bash
npm run release:station9-archive -- --out-dir dist/station9
npm run release:station9-archive -- --verify dist/station9
npm run release:station9-archive -- --check-unchanged dist/station9
npm run release:station9-archive -- --print-version
```

- **Contract-derived version:** the version (`c<candidate>-<12-hex>`) is
  derived deterministically from a SHA-384 digest over `answers.json` and
  `model/station9-c44-public.json.gz`, so the archive changes only when the
  benchmark contract changes.
- **Reproducible artifacts:** `--out-dir` writes
  `mutinybim-station-9-<version>.tar.gz` (POSIX USTAR with fixed epoch mtime
  and normalized gzip header), `mutinybim-station-9-<version>.manifest.json`,
  CNSA 2.0 `SHA384SUMS`, and compatibility `SHA256SUMS`.
- **Dual licence and attribution:** the archive ships both `LICENSE`
  (Apache-2.0, code) and `LICENSE-DATA` (CC BY 4.0, data), declares
  `"Apache-2.0 AND CC-BY-4.0"` in `manifest.json`, and carries the City of
  Winnipeg / design team of record attribution and limits in its standalone
  `README.md`.
- **Standalone checker:** after unpacking, `node run.mts --output <file>`
  validates an external envelope JSON file with no external npm dependencies on
  Node.js >= 22.18 (`node --experimental-strip-types` on 22.13–22.17).
- **Strict exclusions:** internal development suites (`test-mutations.py`,
  `heavy/`, `station9-in-your-browser.ipynb`, and `tools/mutinybench`) are
  never packaged and are rejected by `--verify`.
