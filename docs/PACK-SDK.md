# Release a data pack: scaffold to signed registry entry

`mutiny pack` takes a data pack from an empty folder to a signed package in a
static registry. A data pack is rows only: classes, parameter sets, zone
purposes and the other data points the
[install gate](ADD-ON-CONTRACT.md#how-a-host-loads-packs) accepts. Nothing in
it runs. Code packs stay outside this path: a host's trust policy refuses
them by default.

The commands wrap the package format (`mutinybim.json`, in
`@permitzip/bim-library`), the install gate's checks (`@permitzip/bim-pack`)
and the kernel's signature envelope. They add no model capability and no MCP
tool.

You need Node 24.7 or later for ML-DSA-87 keys and signatures. The rest runs
on Node 22.13.

## 1. Scaffold

```sh
mutiny pack init acme-retention --author-id acme-jane --author-name "J. Doe"
cd acme-retention
```

The name is `<publisher>-<name>` or `@<publisher>/<name>`. The package is
`@acme/retention` and the pack id is `acme_retention`: an add-on's rows sit
under its publisher's scope.

The folder follows the [tutorial planter's](YOUR-FIRST-ADD-ON.md) layout:

| File | What it is |
| --- | --- |
| `package.json` | Apache-2.0, private, version 0.1.0 |
| `LICENSE` | The Apache-2.0 text |
| `mutinybim.json` | The package manifest, contents listed without hashes |
| `addons/acme_retention.json` | One class (a generic model) and a parameter set (a volume in m3 and a note) |
| `test/pack.test.mjs` | The pack's own tests, run with `node --test` |
| `examples/list-retention.ts` | A read-only script that lists parts with the class |
| `README.md` | These steps, for the pack |

`--author-id` is your id as a publisher. It goes into `authors` and the
rights declaration, and your key is made for it in step 4.

## 2. Test

```sh
mutiny pack test
```

This runs the checks a host runs before it installs the pack. Each add-on
file reads as a data add-on, builds, and passes `runPackConformance`. Its id
must be its scope's namespace, and its version must match the package. A
`LICENSE` file is required. Then it runs the pack's own tests. Exit 0 means
everything passed.

## 3. Build

```sh
mutiny pack build
```

This writes `mutinybim.json` with a hash of each content file and packs
`dist/acme-retention-0.1.0.tgz`. The package holds the listed contents,
`LICENSE` and `README.md`. `package.json`, the tests and the examples stay
out. Content hashes are `sha512` by default (CNSA 2.0, see
[cryptography](CRYPTOGRAPHY.md)). Readers before this release accept only
`sha256`: build with `--hash sha256` for them. The build prints the
package digest, which a model's pin names.

## 4. Sign

Make a key once, then sign each release:

```sh
mutiny pack key --out ~/keys/acme-jane.mldsa87.key
mutiny pack sign dist/acme-retention-0.1.0.tgz --key ~/keys/acme-jane.mldsa87.key
```

`pack key` makes an ML-DSA-87 (NIST FIPS 204) key pair. Run in the pack
folder, it takes the author from `mutinybim.json`. Keep the `.key` file
private: it never goes into a package or a repository. Share
`acme-jane.mldsa87.pub.json` with the people who install your packs. A key
file is never overwritten.

`pack sign` signs the manifest's canonical bytes with ML-DSA-87. It adds
`signatures/1.json`, a `SignatureEnvelope` with algorithm `ml-dsa-87`. The
manifest lists every content hash, so the signature covers every byte. The
key's holder must be one of the package's authors. Agents can't sign. There
is no Ed25519, P-256 or RSA path. A package signature with an algorithm
that neither CNSA 2.0 nor CNSA 1.0 approves is refused when it is added,
verified or published.

Check the result against the keys you trust:

```sh
mutiny pack verify dist/acme-retention-0.1.0.tgz --trust ~/keys/acme-jane.mldsa87.pub.json
```

One changed byte in any file fails the hash or signature check.

## 5. Publish

```sh
mutiny pack publish dist/acme-retention-0.1.0.tgz --registry ../registry --name "Acme packs"
```

This adds the package to a static registry folder: `registry.json`,
`index/acme/retention.json` and `packages/acme/retention/0.1.0.tgz`. Serve
the folder as it is from a bucket, GitHub Pages or a file server.
Publishing checks the manifest, the hashes, the contents, and that someone
signed it. Whose signature it is gets checked by whoever installs it, against
the keys they trust. A published version never changes: publishing the same
bytes again does nothing, and other bytes for that version are refused.
Publishing straight to a URL is later work.

## Installing

A host reads the registry with `RegistryClient` and puts the package through
the install gate (`checkOutsidePackage`), with an identity provider that
trusts your public key (`createMlDsa87Provider`). A person approves the
exact version before a model can pin it.

## Not yet

- Searching registries (`mutiny pack search`) and a public index.
- A verified publisher identity: who holds which key. Today the installer
  decides which public keys to trust.
- Code packs.
