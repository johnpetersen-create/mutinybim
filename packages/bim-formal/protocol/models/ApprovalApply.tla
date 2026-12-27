--------------------------- MODULE ApprovalApply ----------------------------
EXTENDS Integers, Sequences

CONSTANT Mutant
Branches == {"main", "proposal"}
People == {"owner", "reviewer"}
Calls == {"a", "b"}
Outputs == {"one", "two"}

VARIABLES head, preview, approval, status, calls, commits
vars == <<head, preview, approval, status, calls, commits>>

Absent == [branch |-> "-", person |-> "-", output |-> "-", base |-> -1]
Intent(b, p, o, r) == [branch |-> b, person |-> p, output |-> o, base |-> r]

Init ==
  /\ head = [b \in Branches |-> 0]
  /\ preview = Absent /\ approval = Absent /\ status = "idle"
  /\ calls = [c \in Calls |-> Absent] /\ commits = <<>>

Preview(b, p, o) ==
  /\ status = "idle"
  /\ preview' = Intent(b, p, o, head[b])
  /\ status' = "waiting"
  /\ UNCHANGED <<head, approval, calls, commits>>

Approve(p) ==
  /\ status = "waiting"
  /\ p = preview.person
  /\ approval' = preview
  /\ status' = "approved"
  /\ UNCHANGED <<head, preview, calls, commits>>

EndWaiting ==
  /\ status = "waiting"
  /\ status' = "closed"
  /\ UNCHANGED <<head, preview, approval, calls, commits>>

\* A separate ordinary edit can stale the preview at any time.
Advance(b) ==
  /\ head[b] < 2
  /\ head' = [head EXCEPT ![b] = @ + 1]
  /\ UNCHANGED <<preview, approval, status, calls, commits>>

Begin(c, b, p, o) ==
  /\ calls[c] = Absent
  /\ status = "approved" \/ (status = "waiting" /\ Mutant = "no-human")
  /\ p = preview.person
  /\ b = preview.branch \/ Mutant = "wrong-branch"
  /\ o = preview.output \/ Mutant = "summary-only"
  /\ head[b] = preview.base
  /\ calls' = [calls EXCEPT ![c] = Intent(b, p, o, preview.base)]
  /\ UNCHANGED <<head, preview, approval, status, commits>>

\* The intended apply contract atomically rechecks the head at the durable
\* boundary. A call whose preview is stale must stop even if it was approved.
Finish(c) ==
  /\ calls[c] # Absent
  /\ LET req == calls[c] IN
       /\ head[req.branch] < 2
       /\ head[req.branch] = req.base \/ Mutant = "no-final-fence"
       /\ head' = [head EXCEPT ![req.branch] = @ + 1]
       /\ commits' = Append(commits, [intent |-> req, foundAt |-> head[req.branch]])
  /\ calls' = [calls EXCEPT ![c] = Absent]
  /\ status' = "applied"
  /\ UNCHANGED <<preview, approval>>

Cancel(c) ==
  /\ calls[c] # Absent
  /\ calls' = [calls EXCEPT ![c] = Absent]
  /\ UNCHANGED <<head, preview, approval, status, commits>>

Next ==
  \/ \E b \in Branches, p \in People, o \in Outputs: Preview(b, p, o)
  \/ \E p \in People: Approve(p)
  \/ EndWaiting
  \/ \E b \in Branches: Advance(b)
  \/ \E c \in Calls, b \in Branches, p \in People, o \in Outputs: Begin(c, b, p, o)
  \/ \E c \in Calls: Finish(c) \/ Cancel(c)

Spec == Init /\ [][Next]_vars

HumanApproved == Len(commits) = 0 \/ approval # Absent
ExactIntent ==
  \A i \in DOMAIN commits: commits[i].intent = approval
CurrentPreview ==
  \A i \in DOMAIN commits: commits[i].foundAt = commits[i].intent.base
AtMostOneLanding == Len(commits) <= 1

\* Positive coverage: the policy permits a conforming approved apply.
WitnessLanding == Len(commits) = 0
=============================================================================
