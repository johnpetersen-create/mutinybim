// SPDX-License-Identifier: Apache-2.0
import { execFile, type ChildProcess, type ExecFileOptions } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { promisify } from "node:util";
import { getHeapStatistics } from "node:v8";
import { ShortOfMemoryError } from "./render/words";

/**
 * One memory budget for the work a server does in processes of their own:
 * pictures and PDFs, linked plans and surfaces, IFC conversions, scripts in
 * its own box. Each
 * kind has a limit of its own, but together those limits pass what the
 * machine has, and then the system ends a process of its choice, which can be
 * the server.
 *
 * Work takes a share before its process starts and gives it back when the
 * process has ended, not when it is told to. A share covers what that kind of
 * work usually takes and grows with its process. Work that doesn't fit waits: someone's request goes ahead
 * of background work, each in the order it came. A process that is only kept
 * warm gives its share up as soon as anyone needs it.
 */

const GROW_MB = 256;
const WATCH_MS = 250;

export const CHILD_MEMORY = {
  /** Kept free besides the budget and the server's own heap limit: the system, and what the server holds outside its heap. */
  spareMb: 512,
  /** Never less than this, whatever the machine: the largest single job (an IFC conversion) fits. */
  leastMb: 2304,
  /** Someone's request waits this long for background work to end by itself. Then that work is stopped, and can run again. */
  yieldMs: 5_000,
} as const;

/** What each kind of work asks for at its start, and the most it is expected to grow to. */
export const CHILD_SHARES = {
  linkedPlan: { startMb: 768, mostMb: 1792, waitMs: 30_000 },
  /** All of a run's links get 30 s together, so one gives up on memory well before that and says the server is busy. */
  linkedSurfaces: { startMb: 512, mostMb: 1280, waitMs: 15_000 },
  /** Minutes of someone's upload, so everything else is stopped before it. Only its heap has a limit: it can pass the most. */
  ifcConversion: { startMb: 1024, mostMb: 2304, waitMs: 60_000, givesWay: "last" },
  /** The script's heap has a limit of 1,024 MB; the rest is for the process that watches it. The whole box is measured. */
  script: { startMb: 1280, mostMb: 1280, waitMs: 30_000, givesWay: "late" },
} as const satisfies Record<string, MemoryAsk>;

/** Memory a process holds now, MB; null where the system doesn't say. */
export function residentMb(pid: number | undefined): number | null {
  if (process.platform !== "linux" || pid === undefined) return null;
  try {
    const kb = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    return kb === undefined ? null : Number(kb) / 1024;
  } catch {
    return null; // It ended as we looked.
  }
}

/** Memory a process holds with every process it started, MB. A script's box is several. Pages they share count for each of them. */
export function residentTreeMb(pid: number | undefined): number | null {
  const own = residentMb(pid);
  if (own === null || pid === undefined) return null;
  const startedBy = new Map<number, number[]>();
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    // The worker's status may still be readable. Keep its share and retry at the next sample.
    return own;
  }
  for (const name of names) {
    const one = Number(name);
    if (!Number.isInteger(one)) continue;
    try {
      // "pid (name) state parent": the name can hold anything, a bracket too.
      const stat = readFileSync(`/proc/${one}/stat`, "utf8");
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      const children = startedBy.get(parent);
      if (children) children.push(one);
      else startedBy.set(parent, [one]);
    } catch { /* It ended as we looked. */ }
  }
  let sum = own;
  const next = [...startedBy.get(pid) ?? []];
  for (const one of next) {
    sum += residentMb(one) ?? 0;
    next.push(...startedBy.get(one) ?? []);
  }
  return sum;
}

/** Memory the whole machine still has to give, MB; null where the system doesn't say. */
export function availableMb(): number | null {
  if (process.platform !== "linux") return null;
  try {
    const kb = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1];
    return kb === undefined ? null : Number(kb) / 1024;
  } catch {
    return null;
  }
}

/** What a server can leave its child processes: the machine, less its own heap limit and some to spare. */
export function childMemoryLimitMb(totalMb = Math.min(totalmem(), process.constrainedMemory() || Infinity) / 1048576, heapLimitMb = getHeapStatistics().heap_size_limit / 1048576): number {
  return Math.max(CHILD_MEMORY.leastMb, Math.round(totalMb - heapLimitMb - CHILD_MEMORY.spareMb));
}

export interface MemoryAsk {
  readonly startMb: number;
  readonly mostMb: number;
  /** Background work can wait up to yieldMs for room to grow before starting. Only startMb is charged until it grows. */
  readonly waitForGrowth?: boolean | undefined;
  /** Nobody is waiting for it: it goes after everyone's requests, and stops when one of them needs its memory. */
  readonly background?: boolean | undefined;
  /** How long it may wait for its share. Absent: as long as it takes. */
  readonly waitMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  /** When it is stopped for others that grew: after the other requests, or only once nothing else is left. Absent: with the other requests. */
  readonly givesWay?: "late" | "last" | undefined;
}

export class MemoryShare {
  heldMb = 0;
  mostMb = 0;
  background = false;
  givesWay: MemoryAsk["givesWay"];
  /** Ends a process that is only kept warm. Set while it is idle. `release` follows once it has ended. */
  onNeeded: (() => void) | null = null;
  private readonly stopping = new AbortController();

  constructor(private readonly budget: ChildMemory) {}

  /** Aborts when others need this memory more: end the process at once, and `release` once it has ended. */
  get stop(): AbortSignal { return this.stopping.signal; }

  /** For the budget: its process is being ended. Its memory counts until `release`. */
  end(): void { this.stopping.abort(new ShortOfMemoryError(SHORT_FOR_NOW)); }

  release(): void { this.budget.release(this); }

  /** The process is kept warm for the next job, and `end` stops it when anyone needs the memory. */
  idle(residentNowMb: number, end: () => void): void {
    this.onNeeded = end;
    this.background = false;
    this.heldMb = Math.ceil(residentNowMb);
    this.budget.changed();
  }

  /** Follows what a process and those it started hold. Returns what ends the watch. */
  watch(pid: number | undefined, measure: (pid: number | undefined) => number | null = residentTreeMb): () => void {
    const timer = setInterval(() => this.grown(measure(pid) ?? 0), WATCH_MS).unref();
    return () => clearInterval(timer);
  }

  /** Counts all it holds. The next step up is counted with it, but not past the most. */
  grown(nowMb: number): void {
    if (nowMb > this.heldMb) this.budget.grow(this, Math.ceil(Math.max(nowMb, Math.min(this.mostMb, Math.ceil(nowMb / GROW_MB) * GROW_MB))));
  }
}

interface Waiting {
  readonly ask: MemoryAsk;
  neededMb: number;
  /** A warm process this job would like: its share becomes the job's, unless others need that memory first. */
  readonly warm: MemoryShare | null;
  readonly start: (share: MemoryShare) => void;
}

export const SHORT_FOR_NOW = "The server is short of memory for this right now. Try again in a minute.";

export class ChildMemory {
  /** The one started last at the end. */
  private readonly shares = new Set<MemoryShare>();
  private readonly waiting: Waiting[] = [];
  private yielding: NodeJS.Timeout | undefined;

  constructor(private limit: number | null = null, private readonly yieldMs: number = CHILD_MEMORY.yieldMs) {}

  get limitMb(): number { return this.limit ??= childMemoryLimitMb(); }

  /** What the processes hold or may take. One that was told to stop counts until it has ended. */
  get heldMb(): number {
    let held = 0;
    for (const share of this.shares) held += share.heldMb;
    return held;
  }

  /** The same without those being stopped: what is left once they have ended. Whether to stop yet another goes by this. */
  private get stayingMb(): number {
    let staying = 0;
    for (const share of this.shares) if (!share.stop.aborted) staying += share.heldMb;
    return staying;
  }

  stats(): { readonly limitMb: number; readonly heldMb: number; readonly processes: number; readonly waiting: number } {
    return { limitMb: this.limitMb, heldMb: this.heldMb, processes: this.shares.size, waiting: this.waiting.length };
  }

  /** A share for one process, when there is room: `warm` itself when its process is still there, else a new one. Rejects with `ShortOfMemoryError` past `waitMs`, and with an `AbortError` when `signal` aborts. */
  take(ask: MemoryAsk, warm: MemoryShare | null = null): Promise<MemoryShare> {
    const neededMb = ask.background && ask.waitForGrowth ? Math.max(ask.startMb, ask.mostMb) : ask.startMb;
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      let growth: NodeJS.Timeout | undefined;
      const settle = (done: () => void) => {
        clearTimeout(timer);
        clearTimeout(growth);
        ask.signal?.removeEventListener("abort", onAbort);
        const at = this.waiting.indexOf(entry);
        if (at >= 0) this.waiting.splice(at, 1);
        done();
      };
      const giveUp = (err: Error) => {
        settle(() => reject(err));
        this.changed();
      };
      const onAbort = () => giveUp(new DOMException("Nobody is waiting for this any more.", "AbortError"));
      const entry: Waiting = { ask, neededMb, warm, start: (share) => settle(() => resolve(share)) };
      this.waiting.push(entry);
      if (ask.signal?.aborted) return onAbort();
      ask.signal?.addEventListener("abort", onAbort, { once: true });
      // Allow a running job to finish, but don't keep the print queue waiting
      // for a worst case. After the grace period the usual starting share applies.
      if (neededMb > ask.startMb && this.yieldMs < (ask.waitMs ?? Infinity)) {
        growth = setTimeout(() => {
          entry.neededMb = ask.startMb;
          this.changed();
        }, this.yieldMs);
      }
      if (ask.waitMs !== undefined) {
        timer = setTimeout(() => {
          this.say("a job waited and wasn't started", { neededMb: entry.neededMb });
          giveUp(new ShortOfMemoryError(SHORT_FOR_NOW));
        }, Math.max(0, ask.waitMs));
      }
      this.changed();
    });
  }

  release(share: MemoryShare): void {
    if (this.shares.delete(share)) this.changed();
  }

  /** Lets in whoever fits now. Nothing passes the one that is next: small jobs would keep a large one waiting for good. */
  changed(): void {
    for (let next = this.next(); next; next = this.next()) {
      const { ask, neededMb, warm } = next;
      const kept = warm && this.shares.has(warm) && !warm.stop.aborted ? warm : null;
      const keptMb = kept?.heldMb ?? 0;
      const others = this.heldMb - keptMb;
      // Alone, a job always gets its turn, however small the budget.
      if (others <= 0 || others + neededMb <= this.limitMb) {
        const share = kept ?? new MemoryShare(this);
        this.shares.delete(share);
        share.onNeeded = null;
        share.heldMb = ask.startMb;
        share.mostMb = ask.mostMb;
        share.background = ask.background === true;
        share.givesWay = ask.givesWay;
        this.shares.add(share);
        next.start(share);
      } else if (this.stayingMb - keptMb + neededMb <= this.limitMb) {
        // It fits once those being stopped have ended, and each of them asks here again.
        return;
      } else if (!this.endOneIdle(kept)) {
        if (!ask.background && [...this.shares].some((share) => share.background && !share.stop.aborted)) this.yieldSoon();
        return;
      }
    }
    clearTimeout(this.yielding);
    this.yielding = undefined;
  }

  /** A process passed its share. Room is made by those that lose least: idle, then background, then the request started last, a script, and a long job last of all. */
  grow(share: MemoryShare, toMb: number): void {
    share.heldMb = toMb;
    while (this.stayingMb > this.limitMb && !share.stop.aborted) {
      if (this.endOneIdle()) continue;
      const running = [...this.shares].filter((one) => !one.stop.aborted);
      // Nobody else to ask: the process's own limit holds it.
      if (running.length < 2) return;
      const last = running.findLast((one) => one.background) ?? running.findLast((one) => !one.givesWay) ?? running.findLast((one) => one.givesWay === "late") ?? running.at(-1);
      if (!last) return;
      this.stopOne(last, "a job was stopped, because together the processes grew past their budget");
    }
  }

  private next(): Waiting | undefined {
    return this.waiting.find(({ ask }) => !ask.background) ?? this.waiting[0];
  }

  private endOneIdle(except: MemoryShare | null = null): boolean {
    for (const share of this.shares) {
      if (!share.onNeeded || share === except) continue;
      const end = share.onNeeded;
      share.onNeeded = null;
      share.end();
      end();
      return true;
    }
    return false;
  }

  private yieldSoon(): void {
    this.yielding ??= setTimeout(() => {
      this.yielding = undefined;
      const next = this.next();
      if (!next || next.ask.background) return;
      for (const share of [...this.shares].reverse()) {
        if (this.stayingMb + next.ask.startMb <= this.limitMb) break;
        if (share.background && !share.stop.aborted) this.stopOne(share, "background work was stopped for someone's request");
      }
      this.changed();
    }, this.yieldMs).unref();
  }

  private stopOne(share: MemoryShare, how: string): void {
    this.say(how, { itsMb: share.heldMb, background: share.background });
    share.end();
  }

  /** One line for every way work is refused or stopped for lack of memory: sizes and counts, never what the work was on. */
  say(how: string, facts: Readonly<Record<string, number | boolean | null>> = {}): void {
    const free = availableMb();
    console.warn(`[mutinybim] short of memory: ${how}`, {
      ...facts, freeMb: free === null ? null : Math.round(free), childrenMb: this.heldMb, childrenLimitMb: this.limitMb,
      processes: this.shares.size, waiting: this.waiting.length,
    });
  }
}

/** This server's one budget. */
export const childMemory = new ChildMemory();

/** Calls `then` once a process has really ended, or now when it already has or never started. A process that was sent a signal still holds its memory for a moment. */
export function afterExit(child: ChildProcess, then: () => void): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) then();
  else child.once("exit", then);
}

/** Node throws this at once, instead of a process, when the system has no memory for one. */
export const isOutOfMemory = (err: unknown): boolean => err instanceof Error && "code" in err && err.code === "ENOMEM";

/** Runs Node on a file within the budget. `ask.signal` ends the wait and the process. Rejects with `ShortOfMemoryError` when it can't start in time, or has to stop for others. */
export async function execNodeWithin(ask: MemoryAsk, args: readonly string[], options: Omit<ExecFileOptions, "signal" | "encoding" | "killSignal">, budget = childMemory): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const share = await budget.take(ask);
  let unwatch = () => {};
  let child: ChildProcess | undefined;
  try {
    const running = promisify(execFile)(process.execPath, [...args], { ...options, encoding: "utf8", killSignal: "SIGKILL", signal: ask.signal ? AbortSignal.any([ask.signal, share.stop]) : share.stop });
    child = running.child;
    unwatch = share.watch(child.pid);
    return await running;
  } catch (err) {
    throw isOutOfMemory(err) || (share.stop.aborted && !ask.signal?.aborted) ? new ShortOfMemoryError(SHORT_FOR_NOW) : err;
  } finally {
    unwatch();
    if (child) afterExit(child, () => share.release());
    else share.release();
  }
}
