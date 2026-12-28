# Why the local CLI or a model file won't open

`mutiny doctor` tells apart the common reasons the local CLI fails to start or
refuses a model file. It only reads:

```sh
mutiny doctor
mutiny doctor model.model.json
mutiny doctor model.model.json --json
mutiny doctor --probe-opt-in-addons
```

In a source checkout, run `npm run mutiny -- doctor`.

## The checks

Each check has an id, a status (`ok`, `warning`, `failed` or `skipped`) and one
sentence that says what to do.

| Check | What it tells apart |
| --- | --- |
| `cli` | Node.js too old, the TypeScript loader (tsx) or the CLI's own packages missing, or the built-in add-ons not starting. |
| `opt-in-addons` | `MUTINYBIM_OPT_IN_ADDONS` empty, or a list that isn't package names. With `--probe-opt-in-addons`, each listed package: not installed, broke while loading, or loaded and refused by the local hosts. |
| `model` | No file at that path, a file that can't be read, a file that isn't a model, a single-model snapshot, or a saved model server or web-app file. |
| `folder` | Whether the system refuses writes to the file's folder. A read-only folder is a warning, not a failure. |

`--json` prints one object, `{ "checks": [...] }`. A failed opt-in add-on also
has `package` and `cause` (`missing`, `load_error` or `denied`). The command
exits with 1 when a check failed and 2 on bad usage.

## What it does not do

It starts no server, runs no script, reads no credentials and writes nothing.
Of the environment it reads only `MUTINYBIM_OPT_IN_ADDONS`. A message never
repeats a path, the text of a bad opt-in list or a loader's error, since any of
them can hold something private.

By default the opt-in list is checked by name only; no add-on is loaded.
`--probe-opt-in-addons` loads the listed packages and checks their manifests by
the rules the local hosts use. Loading runs those packages' code in this
process, as host startup does, so probe only packages you trust. No tools are
enabled and no model pins change.

For a saved model server or a saved web-app file, it reads Main and counts the
saved changes and copies. It restores nothing and does not check them. Other
`mutiny` commands open one model: export Main's head to a model file to use
them.

The folder check asks the system without writing a file. A passed check does
not promise a save will work. On Windows a passed check says nothing about the
folder's access list, so it is reported as `skipped`.

It does not repair, migrate or check the design of a model.
