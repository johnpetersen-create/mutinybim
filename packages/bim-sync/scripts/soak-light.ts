// SPDX-License-Identifier: Apache-2.0

/** Keep all walkers on their own event loop, separate from bursts of edit predictions. */
export function mixedGroups(peers: number, people: number) {
  const ids = Array.from({ length: peers }, (_, i) => i);
  const editors = ids.slice(people);
  return [ids.slice(0, people), editors.filter((_, i) => !(i % 2)), editors.filter((_, i) => i % 2)].filter(g => g.length);
}

export type SendSample = { index: number; sent: number; late: number; maxMs: number };

/** Check the original timeline, including both registration positions and the gap while away.
 * Every walker sends once per scheduled position. Exactly one percent late is over budget. */
export function checkSends(people: number, positions: readonly { index: number }[], sendTrace: SendSample[],
  sent: number, lateSends: number) {
  const plannedSends = people * positions.length;
  const complete = sent === plannedSends && sendTrace.length === positions.length &&
    sendTrace.every((s, i) => s.index === positions[i]!.index && s.sent === people && s.late >= 0 && s.late <= s.sent) &&
    sendTrace.reduce((sum, sample) => sum + sample.late, 0) === lateSends;
  return { plannedSends, sendTrace, complete, withinSendBudget: complete && lateSends * 100 < plannedSends };
}

type Pose = { key: string; index: number; actor: string; bytes: number };
type Position = { index: number; warmup: boolean };

/**
 * Same per-recipient checks as PresenceLedger, indexed by (recipient, sender, position).
 * Only one process owns walkers. Editors should never receive any position.
 * Keep all samples, including arrivals from peer zero's slow socket.
 */
export class WalkLedger {
  private readonly planned: Uint8Array;
  private readonly seen: Uint8Array;
  private readonly last: Int32Array;
  private readonly firstBack: number;
  private readonly latency: number[];
  private readonly accepted = new Map<string, Pose>();
  private readonly expected: number;
  private received = 0;
  private duplicates = 0;
  private orderingViolations = 0;
  unexpected = 0;

  constructor(private readonly people: number, walkers: number, positions: readonly Position[]) {
    this.planned = new Uint8Array(positions.at(-1)!.index + 1);
    this.firstBack = positions.find(p => p.warmup && p.index > 0)!.index;
    let required = 0;
    for (const { index, warmup } of positions) {
      this.planned[index] = warmup ? 2 : 1;
      if (!warmup) required++;
    }
    this.seen = new Uint8Array(walkers * people * this.planned.length);
    this.last = new Int32Array(walkers * people).fill(-1);
    this.expected = walkers * (people - 1) * required;
    this.latency = new Array<number>(this.expected);
  }

  /** Only cache the result of a successful, synchronous SyncClient onPresence callback.
   * Equal full frames include the connection id and every field of the pose and actor.
   * A miss always goes back through the real parser and the exact-pose checks. */
  remember(raw: string, key: string, index: number, actor: string) {
    if (this.accepted.size >= 2048) this.accepted.clear();
    this.accepted.set(raw, { key, index, actor, bytes: Buffer.byteLength(raw) });
  }
  lookup(raw: string) { return this.accepted.get(raw); }

  record(peer: number, _key: string, index: number, elapsed: number, actor: string, rejoining: boolean) {
    // observePresence already matched the actor to the integral x coordinate.
    const sender = Number(actor.slice(5));
    const channel = peer * this.people + sender;
    if (peer === sender || channel >= this.last.length || !this.planned[index] || (index >= this.firstBack) !== rejoining) {
      this.unexpected++;
      return;
    }
    const slot = channel * this.planned.length + index;
    if (this.seen[slot]) { this.duplicates++; return; }
    this.seen[slot] = 1;
    if (index <= this.last[channel]!) this.orderingViolations++;
    else this.last[channel] = index;
    if (this.planned[index] === 1) this.latency[this.received++] = elapsed;
  }

  get pending() { return this.expected - this.received; }

  result() {
    this.latency.length = this.received;
    return { latency: this.latency, drops: this.pending, duplicates: this.duplicates, unexpected: this.unexpected,
      orderingViolations: this.orderingViolations };
  }
}

export type ScheduledPosition = Position & { offsetMs: number };

/**
 * Open-loop position clock. Timer callbacks and busy receive callbacks may both
 * service the clock. Only the absolute deadline decides if a pose may be offered.
 * A transport still opening leaves the original deadline outstanding.
 */
export class PositionClock {
  private timer?: NodeJS.Timeout;
  private next = 0;
  private due: number;
  private running = false;

  constructor(private readonly at: number, private readonly schedule: readonly ScheduledPosition[],
    private readonly now: () => number, private readonly send: (pose: ScheduledPosition, due: number) => boolean) {
    this.due = at + schedule[0]!.offsetMs;
  }

  start() {
    this.running = true;
    this.wake();
  }

  /** If a burst of reads is keeping the event loop busy, serve an overdue timer between frames. */
  onRead(arrived: number) {
    if (this.running && arrived >= this.due) this.wake();
  }

  private wake() {
    clearTimeout(this.timer);
    while (this.running && this.now() >= this.due) {
      if (!this.send(this.schedule[this.next]!, this.due)) break;
      this.next++;
      if (this.next === this.schedule.length) {
        this.running = false;
        return;
      }
      this.due = this.at + this.schedule[this.next]!.offsetMs;
    }
    if (this.running) this.timer = setTimeout(() => this.wake(), Math.max(1, this.due - this.now()));
  }

  stop() {
    clearTimeout(this.timer);
    this.running = false;
    return this.schedule.length - this.next;
  }
}
