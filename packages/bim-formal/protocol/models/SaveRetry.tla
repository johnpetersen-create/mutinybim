----------------------------- MODULE SaveRetry -----------------------------
EXTENDS Integers, Sequences, FiniteSets

CONSTANT Mutant
Clients == {"a", "b"}
Keys == {"k0", "k1"}
Payloads == {"p0", "p1"}
Nil == "-"

VARIABLES lease, clients, writing, queued, abandoned, durable, lostKeys, event
vars == <<lease, clients, writing, queued, abandoned, durable, lostKeys, event>>

RequestState(phase, key, payload, term, rev) ==
  [phase |-> phase, key |-> key, payload |-> payload, term |-> term, rev |-> rev]
Decision(key, payload, term, fence) ==
  [key |-> key, payload |-> payload, term |-> term, fence |-> fence]
Step(kind, client, key, payload, answer, rev, count) ==
  <<kind, client, key, payload, answer, rev, count>>

Init ==
  /\ lease = 1
  /\ clients = [c \in Clients |-> RequestState("idle", Nil, Nil, 0, 0)]
  /\ writing = <<>> /\ queued = <<>> /\ abandoned = <<>> /\ durable = <<>>
  /\ lostKeys = {}
  /\ event = Step("init", Nil, Nil, Nil, Nil, 0, 0)

Present(seq, k) == \E i \in DOMAIN seq: seq[i].key = k
IndexOf(seq, k) == CHOOSE i \in DOMAIN seq: seq[i].key = k
KeysOf(seq) == {seq[i].key : i \in DOMAIN seq}
FenceAt(seq, l) == [i \in DOMAIN seq |-> [seq[i] EXCEPT !.fence = l]]

\* Submitting either starts an independent decision or waits for the same key's answer.
\* The first decision starts a write. While that write is in flight, others queue.
Submit(c, k, p) ==
  /\ clients[c].phase # "waiting"
  /\ LET already == Present(writing \o queued, k) \/ (Present(durable, k) /\ Mutant # "duplicate")
         decision == <<Decision(k, p, lease, 0)>>
     IN /\ writing' = IF already \/ Len(writing) > 0 THEN writing ELSE decision
        /\ queued' = IF already \/ Len(writing) = 0 THEN queued ELSE queued \o decision
  /\ clients' = [clients EXCEPT ![c] = RequestState("waiting", k, p, lease, 0)]
  /\ event' = Step("submit", c, k, p, Nil, 0, Len(durable))
  /\ UNCHANGED <<lease, abandoned, durable, lostKeys>>

\* One successful store transaction is a durable batch, after the lease fence.
Write ==
  /\ Len(writing) > 0
  /\ Len(durable) + Len(writing) <= 3
  /\ durable' = durable \o FenceAt(writing, lease)
  /\ writing' = queued
  /\ queued' = <<>>
  /\ event' = Step("write", Nil, Nil, Nil, Nil, 0, Len(durable'))
  /\ UNCHANGED <<lease, clients, abandoned, lostKeys>>

\* One bounded failover. Pending callers reconnect. The old write may still return,
\* but it cannot write under the new lease. Unstarted queued decisions are lost.
Takeover ==
  /\ lease = 1
  /\ lease' = 2
  /\ clients' = [c \in Clients |->
       IF clients[c].phase = "waiting" THEN [clients[c] EXCEPT !.phase = "lost"]
       ELSE clients[c]]
  /\ lostKeys' = KeysOf(writing \o queued)
  /\ abandoned' = writing
  /\ writing' = <<>> /\ queued' = <<>>
  /\ event' = Step("takeover", Nil, Nil, Nil, Nil, 0, Len(durable))
  /\ UNCHANGED durable

ReturnOldWrite ==
  /\ Len(abandoned) > 0
  /\ Len(durable) + Len(abandoned) <= 3
  /\ durable' = IF Mutant = "unfenced" THEN durable \o FenceAt(abandoned, lease) ELSE durable
  /\ abandoned' = <<>>
  /\ event' = Step("old-write", Nil, Nil, Nil, Nil, 0, Len(durable'))
  /\ UNCHANGED <<lease, clients, writing, queued, lostKeys>>

Reply(c) ==
  /\ clients[c].phase = "waiting"
  /\ LET k == clients[c].key
         p == clients[c].payload
         present == Present(durable, k)
         index == IF present THEN IndexOf(durable, k) ELSE Len(durable) + 1
         matches == IF present THEN (durable[index].payload = p \/ Mutant = "wrong-payload") ELSE TRUE
         outcome == IF matches THEN "saved" ELSE "refused"
     IN /\ present \/ (Mutant = "early-ack" /\ Present(writing \o queued, k))
        /\ clients' = [clients EXCEPT ![c].phase = outcome, ![c].rev = index]
        /\ event' = Step("reply", c, k, p, outcome, index, Len(durable))
  /\ UNCHANGED <<lease, writing, queued, abandoned, durable, lostKeys>>

Next ==
  \/ \E c \in Clients, k \in Keys, p \in Payloads: Submit(c, k, p)
  \/ Write
  \/ Takeover
  \/ ReturnOldWrite
  \/ \E c \in Clients: Reply(c)

Spec == Init /\ [][Next]_vars

UniqueKeys == Cardinality(KeysOf(durable)) = Len(durable)
Fenced == \A i \in DOMAIN durable: durable[i].term = durable[i].fence
DurableBeforeSave ==
  \A c \in Clients:
    clients[c].phase = "saved" =>
      /\ clients[c].rev \in DOMAIN durable
      /\ durable[clients[c].rev].key = clients[c].key
SavedPayloadMatches ==
  \A c \in Clients:
    (clients[c].phase = "saved" /\ clients[c].rev \in DOMAIN durable) =>
      durable[clients[c].rev].payload = clients[c].payload

\* Negated coverage predicates. Running TLC with one as the only invariant
\* obtains a shortest legal schedule reaching the corresponding state.
WitnessCrashRetry ==
  ~(event[1] = "reply" /\ event[5] = "saved" /\ lease = 2 /\
    Len(abandoned) = 0 /\ event[3] \in lostKeys /\ durable[event[6]].term = 2)
WitnessDurableReplay ==
  ~(event[1] = "reply" /\ event[5] = "saved" /\ lease = 2 /\
    clients[event[2]].term = 2 /\ durable[event[6]].term = 1)
WitnessConflict ==
  ~(event[1] = "reply" /\ event[5] = "refused")
WitnessTwoRevisions ==
  ~(event[1] = "reply" /\ event[5] = "saved" /\ Len(durable) = 2)
=============================================================================
