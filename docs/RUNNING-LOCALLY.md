# Run MutinyBIM on your computer

The demo, the full Docker stack, the standalone model server with sign-in, and the
other commands you run from the repository root. To use Mutiny without installing
anything, open [app.mutinybim.com](https://app.mutinybim.com).

## The demo

You need Git and Node 22.13 or newer. Start with a fresh checkout, or skip
the first two commands if you are already in the repository root.

```bash
git clone https://github.com/permitzip/mutinybim.git
cd mutinybim
npm ci
npm run demo
```

Open <http://127.0.0.1:3095/m/showcase-demo?view=plan>. The editor opens
the **Showcase Campus** model —
a full multi-discipline creative studio and data hall campus (architecture,
structural steel frame & footings, mechanical RTU/CRAH & flex ductwork,
480V/208V electrical distribution & photometrics, plumbing/gas risers & site
utilities, civil grading TINs, thermal envelope, Project Hub determinations &
deliverables, 50+ Arch D drawing sheets, working copies with revision history,
and a seeded Agent Review Queue) against an in-memory model
on the dev server. The first start
builds the editor (about a minute); later starts reuse that build. Open the
same address in a second window with `&name=Priya` added to edit together.
Nothing is saved when you stop the server.

[Open revision history](http://127.0.0.1:3095/m/showcase-demo?view=history)
to explore the local showcase. Choose **All** and search for `Cooling` to
compare closed, conflicting and merged alternatives. Search for `Rack power`
to expand a long run of edits, or `Rack layout` to compare a moved row in 3D.
The `MEP · Phase 2` branch has landed its electrical changes while mechanical
work remains open. Use `BIM_DEV_SHOWCASE_HISTORY=0 npm run demo` to start
with only the three original working copies.

Other focused showcase demos:

```bash
npm run demo:arch        # two-story architectural pavilion (walls, roofs, stair, RCP, sections)
npm run demo:electrical  # commercial electrical power, lighting, controls, schedules & one-line
npm run demo:enlarged    # enlarged plans, sections & elevations with live callout bubbles
npm run demo:mechanical  # legacy mechanical-only rooftop unit & duct fixture (f-a-demo)
```

To start without a building, run `npm run demo:blank`. It opens an empty model
with one level at <http://127.0.0.1:3095/m/blank-demo?view=plan>, ready for you
to link your own IFC file. The model starts empty every time, but linked files
stay linked until you unlink them.

## The full stack, with Docker

You need Docker with Compose v2. Stop the in-memory demo with Ctrl+C first.
Both servers use port 3095. Docker starts a separate model and does not
import work from the in-memory demo.

```bash
docker compose up --build
```

Open <http://localhost:3095/m/demo?view=plan>. This time the editor talks to
the real model server, which keeps every edit in Postgres: stop the stack,
start it again, and the model is still there. Open a second window with
`&name=Avery` to edit together. The people who can sign in are You, Avery,
Priya and Sam (a local sign-in for one computer; never expose it).
`docker compose down -v` deletes the model. What each service does:
[docker-compose.yml](../docker-compose.yml).

## Standalone model server with browser sign-in

Use Docker with the Compose plugin. The standalone stack has its own project and
database volume. An existing project-backed installation can continue using
the command above with its original volume and project permissions. Both
stacks use the same loopback ports, so stop the running stack before switching.

```bash
docker compose -f compose.native.yml up --build -d
```

1. Open `http://127.0.0.1:3095/m/east-plant?view=plan`. Use the exact host in
   this address. The local development accounts are `mara` and `jules`, with
   the demo password `east-plant-local-demo`. An operator may set
   `MUTINYBIM_DEMO_PASSWORD` to a replacement of at least 16 characters.
2. Sign in as Mara. Open **Manage → Manage members** and copy **Your person ID**.
   A first sign-in creates a person. The operator then designates the first
   owner. Substitute Mara’s copied ID for `PERSON_UUID` in this command.

   ```bash
   docker compose -f compose.native.yml exec authority node --import tsx src/create-native-model.ts east-plant --owner PERSON_UUID
   ```

3. Reload the model and sign in again. In a second browser profile sign in as
   Jules and copy Jules’s person ID. From Mara’s **Manage members**, look up
   that ID, choose a role and confirm. Jules can now reopen East plant with
   those permissions. **Manage → Sign out** ends the current tab’s session.
4. To stop and resume with the saved model and roles, run
   `docker compose -f compose.native.yml down`, then
   `docker compose -f compose.native.yml up -d`. Keep the named volume.

For another provider, register `http://127.0.0.1:3095/auth/native/callback`
for local testing, set `MUTINYBIM_OIDC_ISSUER` and `MUTINYBIM_OIDC_CLIENT_ID`
and, for a confidential client, `MUTINYBIM_OIDC_CLIENT_SECRET`. Recreate
the authority with the new configuration. The bundled development provider still
listens on `127.0.0.1:9999`. The authority accepts sign-in from its configured
issuer. An identity at a different issuer
is a separate person. [Native session and role guide](../services/bim-authority/NATIVE-SESSIONS.md)

## Contributing code or documentation

Install the model server dependencies before running tests or type checks.
The docs site also has a separate lockfile. See [Contributing](../CONTRIBUTING.md)
for the full setup and sign-off rules.

```bash
npm ci --prefix services/bim-authority
npm run check:changed
```

To build the documentation site locally after the root `npm ci`, run

```bash
npm ci --prefix tools/docs-site
npm run build --prefix tools/docs-site
```

## Other root commands

```bash
npm test           # unit tests (Jest)
npm run typecheck  # TypeScript for everything (first run: npm ci --prefix services/bim-authority)
npm run lint       # ESLint, including the boundary and license rules
npm run example -- rooftop-unit   # run an example script against a fresh model (packages/bim-script/examples)
npm run mutinybim-script -- run script.json --slice slice.json   # run a script against a model slice
npm run mutiny -- doctor [model.json]   # why the CLI or a model file won't open; reads only
npm run mcp        # the tool server on stdio, for an assistant to start
npm run mcp:http   # the tool server at http://127.0.0.1:3333/mcp
npm run perf:bim:ci    # the perf gate at 250k (MUTINYBIM_PERF_BUDGETS=relative on a busy machine)
npm run perf:suites    # the perf tests that build a full-size model, one at a time
npm run proof-packs -- origin/main HEAD   # the proof-pack commit rule over a range
```

`BIM_DEV_PORT=3096 npm run demo` starts the demo on another port.

To keep a reusable parts catalog on this computer, run the in-process demo with
`BIM_DEV_FIRM_PARTS_DB="$HOME/mutinybim-parts.sqlite" npm run demo`.
This starts the editor on loopback. Publish a drawn part and its sizes in one
project, then open **Place part** in another. Restart with the same database
file to keep revisions and publish receipts. If a save reply was lost, opening
the editor at the same address with the same browser profile and demo name
recovers the original publish. Demo project models still live in memory.
The [RTU-10 walkthrough](../packages/bim-editor/demo/firm-parts.md) includes two
sample projects for trying publish, placement and update review.

## Measure the sync hub

Run `npm run soak -- --peers 16 --minutes 5 --seed 1 --out tmp/soak-16` on a quiet machine.
A separate loopback WebSocket hub uses an in-memory store. Every 500 ms one seeded peer
edits the model and each active peer sends presence. Half reconnect together and one later
reads slowly. Latencies start at the scheduled tick and end at receipt of a changeset,
author outcome or another peer's presence. The load comes from two to eight worker processes.
Inspect `soak.json` for generator lag flags, revision and idempotency checks, snapshot
catch-up, the stream hash and hub heap and RSS every 10 seconds. Post `soak.md` on
[#1522](https://github.com/permitzip/mutinybim/issues/1522) with hardware, OS, Node,
commit, arguments, concurrent work and any lag flag. Compare runs with matching inputs.

### Walkers and agents together

Add `--people 3` to a run, for example
`npm run soak -- --peers 8 --people 3 --minutes 0.2`. `--peers` counts everyone. The first
three peers walk and send their position twice a second by default. The other five are agents. Once a
second up to eight of them each create or edit a view of their own. Everyone disconnects
halfway through. The schedule leaves two seconds for the reconnect.

Use `--position-hz` with `--people` to choose a whole number from 1 to 12. For a minute
with 50 walkers and 450 editing agents at the viewer's maximum rate, run
`npm run soak -- --peers 500 --people 50 --minutes 1 --position-hz 12 --out tmp/soak-50`.
The limit of three million planned deliveries includes the chosen rate.

In `soak.json`, `walk.clients` gives each peer's received walk message count and UTF-8
payload bytes, including first positions. Agents should receive zero. Each walker's first
position after joining puts them in the walk, so only later positions enter the delivery
check. `walk.positionAgeMs` measures time from the scheduled send to each checked arrival.
`walk.sendLagMs` measures time from the same schedule to actual dispatch, including first
positions. `walk.lateSends` counts sends delayed by more than one position period. A slow
reconnect can delay dispatch. The original deadlines still apply.

`ok` in `soak.json` is true only if every position and edit reached everyone due to get it,
once and in order. Each edit also needs one receipt that names its revision in the hub's
log, and the right author there. The command exits with 1 if `ok` is false.

### The hub and the load in separate processes

Use two terminals, or two machines on the same commit. Give both the same `--peers`,
`--people`, `--position-hz`, `--minutes` and `--seed`.

1. Start the hub with `npm run soak -- --hub-only 3941 --peers 8 --people 3 --minutes 0.2`.
2. On two machines, forward the port privately. For example, run
   `ssh -N -L 3941:127.0.0.1:3941 <hub machine>` on the machine that sends the load.
3. Start the load with
   `npm run soak -- --driver-only 3941 --peers 8 --people 3 --minutes 0.2 --out tmp/soak-split`.

The hub holds an empty model in memory and exits after one run. Both commands use only
127.0.0.1, and there is no option for another address. The load starts only after a soak
hub with the same options answers, so it does not start against a normal MutinyBIM server.
The driver writes the report and times everything on its own clock, so latency includes the
network. `machine` describes the driver, so note the hub machine's hardware too.
`--freeze-ms` works only when one command runs both.
