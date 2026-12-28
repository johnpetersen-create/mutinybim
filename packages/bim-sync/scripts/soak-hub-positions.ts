// SPDX-License-Identifier: Apache-2.0
import type { RawData } from "ws";
import type { HubConnection, SyncHub } from "../src";
import { now, percentiles } from "./soak-workload";

type Position = {
  id: string; received: number; start: number; finish: number;
  registration: boolean; fanouts: number; first?: number; last?: number;
};
type Bucket = { frames: number; other: number; positions: Position[] };
const bucket = (): Bucket => ({ frames: 0, other: 0, positions: [] });

// Recognize only the compact JSON produced by SyncClient and SyncHub. Avoid
// parsing twice. The hub still validates the frame and the driver separately
// validates each delivery. An idle roster announcement is not a position.
const isWalk = (data: string) => data.startsWith('{"type":"presence",') && data.includes('"walk":{');

function summary(rows: Position[]) {
  const sent = rows.filter(p => p.first !== undefined);
  const last = rows.filter(p => p.last !== undefined);
  return {
    n: rows.length,
    registrations: rows.filter(p => p.registration).length,
    fanouts: rows.reduce((n, p) => n + p.fanouts, 0),
    noFanout: rows.length - sent.length,
    missingLast: sent.length - last.length,
    queueMs: percentiles(rows.map(p => p.start - p.received)),
    handlingMs: percentiles(rows.map(p => p.finish - p.start)),
    finishMs: percentiles(rows.map(p => p.finish - p.received)),
    firstSendMs: percentiles(sent.map(p => p.first! - p.received)),
    lastSendMs: percentiles(last.map(p => p.last! - p.received)),
  };
}

export class HubPositions {
  private readonly warmup = bucket();
  private readonly timed = bucket();
  private readonly drain = bucket();
  private readonly registered = new Set<string>();
  // Each socket has its own Promise queue. At most one pose per sender
  // can be in handle(), including while another socket's handle() awaits.
  private readonly pending = new Map<string, Position>();
  private start = Infinity;
  private end = Infinity;
  private firstTraffic?: () => void;
  private recipients = 0;
  private frame = "";
  private current?: Position;
  private errorFrame = false;
  private walkFrame = false;
  private malformed = 0;
  private unmatchedFanouts = 0;

  constructor(private readonly clock = now) {}

  window(at: number, durationMs: number, people: number, firstTraffic?: () => void) {
    this.firstTraffic = firstTraffic;
    this.start = at;
    this.end = at + durationMs;
    this.recipients = people - 1;
  }

  enqueue(queue: Promise<void>, hub: Pick<SyncHub, "handle">, conn: HubConnection, bytes: RawData) {
    const received = this.clock();
    if (this.firstTraffic) {
      this.firstTraffic();
      this.firstTraffic = undefined;
    }
    const group = received < this.start ? this.warmup : received < this.end ? this.timed : this.drain;
    group.frames++;
    return queue.then(() => {
      const start = this.clock();
      const data = bytes.toString();
      if (!isWalk(data)) {
        group.other++;
        return hub.handle(conn, data);
      }
      const id = conn.id;
      const pose: Position = { id, received, start, finish: 0, registration: !this.registered.has(id), fanouts: 0 };
      this.registered.add(id);
      this.pending.set(id, pose);
      return hub.handle(conn, data).finally(() => {
        pose.finish = this.clock();
        // An unexpected fanout count cannot certify the final call.
        if (!pose.registration && pose.fanouts !== this.recipients) pose.last = undefined;
        group.positions.push(pose);
        this.pending.delete(id);
        if (this.current === pose) {
          this.current = undefined;
          this.frame = "";
        }
      });
    });
  }

  /** Called immediately before each socket.send. One serialized frame is reused in broadcast(). */
  sending(data: string) {
    if (data !== this.frame) {
      this.frame = data;
      this.current = undefined;
      this.errorFrame = data.startsWith('{"type":"error",');
      this.walkFrame = isWalk(data);
      if (this.walkFrame) {
        const sender = /"connectionId":"(\d+)"/.exec(data)?.[1];
        this.current = sender ? this.pending.get(sender) : undefined;
      }
    }
    const pose = this.current;
    if (!pose) {
      if (this.errorFrame) this.malformed++;
      if (this.walkFrame) this.unmatchedFanouts++;
      return;
    }
    pose.fanouts++;
    // Registration reaches a variable number of prior walkers. For the
    // remaining poses read the clock only on the two boundary sends.
    if (pose.registration || pose.fanouts === 1 || pose.fanouts === this.recipients) {
      const t = this.clock();
      pose.first ??= t;
      if (pose.registration || pose.fanouts === this.recipients) pose.last = t;
    }
  }

  report() {
    const groups = [this.warmup, this.timed, this.drain];
    const rows = groups.flatMap(g => g.positions);
    const frames = groups.reduce((n, g) => n + g.frames, 0);
    const other = groups.reduce((n, g) => n + g.other, 0);
    const relative = (t: number) => Math.round((t - this.start) * 1e6) / 1e6;
    return {
      frames, other, malformed: this.malformed, unmatchedFanouts: this.unmatchedFanouts,
      uncounted: frames - other - rows.length,
      positions: summary(rows),
      warmup: { positions: summary(this.warmup.positions) },
      timed: { positions: summary(this.timed.positions) },
      drain: { positions: summary(this.drain.positions) },
      sampleColumns: ["connectionId", "receivedMs", "startMs", "finishMs", "firstSendMs", "lastSendMs", "fanouts", "registration"],
      samples: rows.map(p => [p.id, relative(p.received), relative(p.start), relative(p.finish),
        p.first === undefined ? null : relative(p.first), p.last === undefined ? null : relative(p.last), p.fanouts, p.registration]),
    };
  }
}
