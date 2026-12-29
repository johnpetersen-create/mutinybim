# Save, approval and screen session protocol verification

An opt-in check of three small TLA+ models and a replay against MutinyBIM's
sequencer. No server, MCP tool, repository CI gate, or production command is
added. Use a clean checkout when saving evidence about a commit.

## Run

Use Node 22 or newer and the usual `npm ci` setup for the replay. The model
checks use Java and the official [TLA+ tools v1.7.4 JAR](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4)
as an external command. Keep it outside the repository. The tested JAR's
SHA-256 is `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`.

From the repository root:

```sh
node packages/bim-formal/protocol/verify.mjs --tlc /path/to/tla2tools.jar --out /path/to/new-protocol-evidence
```

Omit `--out` to use a new temporary directory. Set `TLA_TOOLS_JAR` instead of
passing `--tlc` if you prefer. `--only save`, `--only replay`,
`--only approval`, or `--only screen` selects a lane. The command exits nonzero for a failed
check or incomplete run. `evidence.json` identifies the claims, source commit,
scope, tool version, and hashes of the model, configuration, and result files.
Each lane keeps the TLC log. Replay also keeps the extracted event tuples and
the sequencer result. Clean up the generated directory when no longer needed.

## What was checked

| Lane | What it says | What it does not say |
| --- | --- | --- |
| `SaveRetry.tla` | Every reachable state in this finite model has one durable commit per key, no stale-lease commit, and no saved response before a matching durable commit. | The store append is atomic by assumption. Only fresh digest-bearing keys are modeled. No claim about Postgres, old answers, pruning, access policy, or how soon a save completes. |
| `replay.mts` | Four legal schedules from TLC also work in the real `Sequencer` and `GroupCommitMemoryStore`. They cover a write lost over failover, a completed save retried after failover, an in-flight key reused with changed content, and two independent edits. | A controlled pause before the store write supplies the schedule. The database, process kill, and network are not part of this test. |
| `ApprovalApply.tla` | A checked *contract* for one human-approved preview. The exact branch, person, output and revision must match. The durable boundary rechecks the revision and the edit lands at most once. | This is not a proof of hosted approval storage, output binding, or atomic approval consumption. Direct edits and library saves are out of scope. |
| `ScreenSession.tla` | A checked *contract* for one computer-use screen session: stop latches, nothing is sent after a stop, an interrupted batch never resumes, input goes only against the current view, the session stays inside its wall-clock and idle limits, only a value read back confirms an input, cleanup drains in-flight work, and agent input never targets the approval control. | No driver exists yet, so no code is checked. Time is a discrete tick. One session at a time; two sessions sharing one desktop are not modeled. |

The save model uses two clients, two keys, two command payloads and one
lease takeover. It separates the published decision from the durable log
and allows a late write from the old lease to return. The approval model
uses two branches, two people, two output identities and two competing
apply attempts. An unrelated edit can advance either branch before or after
approval. A declined or abandoned request has no happy-path transition.

These are finite safety checks, not a proof across arbitrary system sizes.
A stopped client or an approval that is never answered is allowed. The runs
do not assert progress or treat a terminal scenario as a deadlock failure.

## Controls that must fail

The save check removes one rule at a time: duplicate suppression, the lease
fence, durable-before-ack ordering, or payload matching. The approval check
removes the human gate, branch binding, output binding, or final revision
check. A missing final check is tested both against an unrelated edit and
against two competing applies. The screen session check breaks each of its
eight rules once: focus coming back reopens a stopped session, a queued input
is sent after stop, a look resumes an interrupted batch, a stale view is
accepted, the idle limit is skipped, a repaint confirms an input, cleanup skips
the drain, and the agent clicks the approval control. Passing means TLC found the named invariant
violation for every weakened model. Syntax errors and unrelated violations
don't count.

The replay schedules come from deliberately negated reachability checks in
the **unmodified** save model. TLC reports the shortest schedule that reaches
each goal. Those are coverage witnesses, not counterexamples to the safety
rules. Before reporting a pass, the replay must also reject the first witness
with a deliberately wrong expected committed revision.


## Screen session

`models/ScreenSession.tla` states the rules from issue #3529 for the driver
planned in #3449. The agent looks, plans a short batch against that view and
sends it one input at a time. The person can stop at any point.

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> open: Start
    closed --> open: Start (a new run)
    open --> open: Look, Plan, Send, Result, Change, Tick
    open --> draining: Latch (stop, cancel, error, focus, disconnect)
    open --> draining: Tick (wall or idle limit)
    draining --> draining: Result, Change
    draining --> closed: Cleanup (nothing in flight)
    closed --> closed: Result, Change
    note right of draining
        Refocus exists only in a mutant.
        The intended driver ignores focus coming back.
    end note
```

| Rule | Invariant | Mutant that must break it |
| --- | --- | --- |
| Stop latches until a new Start | `StopLatches` | `refocus-reopens` |
| No input after stop, including planned input | `NoLateInput` | `send-after-stop` |
| An interrupted batch never resumes | `NoSilentResume` | `resume-after-look` |
| Input only against the current view | `FreshAtSend` | `stale-view` |
| Wall-clock and idle limits | `WithinLimits` | `no-idle-check` |
| A repaint is not delivery | `RepaintIsNotDelivery` | `repaint-confirms` |
| Cleanup drains in-flight work and drops the view | `CleanStop` | `no-drain` |
| Agent input never targets the approval control | `ApprovalStaysHuman` | `agent-approves` |

A structural change (a window or dialog) makes the view stale and interrupts
a running batch. So does a new look. Focus loss is a stop. The two
"nothing is sent after" rules compare positions in the log of sent input with
ghost markers recorded when the run latched or the batch was interrupted.
Seven witnesses show the rules are not vacuous: a confirmed input, a repaint
reported as unverifiable, a stop with an input in flight that drains that same
input before closing, a control where the result arrives before stop, a fresh
batch after an interrupted one, a second run after a stop, and an idle expiry.

The limits rule is a bounded safety property: the limit check runs in the same
step as the clock tick. It does not prove that a real timer fires. A replay of
driver traces against the model should follow once a driver exists, as the
save lane does.

`node --test packages/bim-formal/protocol/screen-session.test.mjs` needs no
Java. It checks that the model defines every rule, mutant and witness the lane
runs, that each rule has one mutant, that claim 12 asks for those witnesses,
and that the chart above names every action. This portable suite also checks
that the report rejects missing witness evidence.

Run the full model check separately with Java and the reviewed JAR from above.

```sh
TLA_TOOLS_JAR=/path/to/tla2tools.jar node --test packages/bim-formal/protocol/screen-session.tlc.mjs
```

The explicit integration test fails if the JAR is unavailable. Setting the
variable alone never starts a long model check during the portable tests.

## Connection to the implementation

`packages/bim-sync/src/sequencer.ts` separates decisions shown to peers from
the outcome returned to the author after durability. The replay subclasses
only the timing of `GroupCommitMemoryStore.flush`. Its normal lease fence,
append, key conflict handling and outcome logic still execute.

`packages/bim-mcp/src/scripts/tools.ts` compares the output hash and revision
before asking the host to approve. The apply path checks the revision again
before landing. The formal contract also requires exact approval identity
across an asynchronous resume. `apps/mutinybim-web/src/assistant-approvals.ts`
implements the hosted approval bookkeeping. The bounded check deliberately
does not treat a review of those paths as evidence that the production
deferred workflow meets every part of the modeled contract.

Related implementation tests can be rerun independently:

```sh
npx jest --runInBand --runTestsByPath packages/bim-sync/__tests__/r8-key-reuse.test.ts packages/bim-mcp/__tests__/apply-names-differing-field.test.ts packages/bim-mcp/__tests__/script-sent-once.test.ts packages/bim-mcp/__tests__/oss-local-end-to-end.test.ts
npx tsc -p packages/bim-formal/protocol/tsconfig.json
```
