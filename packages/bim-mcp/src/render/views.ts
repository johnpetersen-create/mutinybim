// SPDX-License-Identifier: Apache-2.0
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import { elementEntries, encodeMeshFile, meshFileBodies, meshFileDigestsOf, type LinkedSurfaceElement, type ModelState, type ViewBackgrounds } from "@permitzip/bim-kernel";
import { modelStatePackSet } from "@permitzip/bim-kernel/packs";
import type { ScriptRenderRequest } from "@permitzip/bim-script";
import type { ScriptRenderedImage } from "../host";
import { renderBackgrounds, type RenderScriptRequestsOptions } from "../scripts/render-images";
import { startRenderProcess } from "./thread";
import type { ViewRenderAnswer, ViewRenderInput } from "./view-worker";
import { viewStderr } from "./view-stderr";
import { RenderJobError } from "./words";

/**
 * Sheet and view pictures for a server that has other people to answer. The
 * drawing (hidden lines, then the native rasterizer) runs in a process of its
 * own with a time limit and a memory limit, a few at once, and stops when its
 * caller goes away. Whatever one picture does, the server keeps answering.
 *
 * A renderer stays up between jobs, because loading the drawing code takes
 * longer than most pictures. It is replaced after `maxJobs`, when it has
 * grown past half its memory, and after anything goes wrong in it.
 */

export const VIEW_RENDER_LIMITS = {
  /** One script's pictures, from asking to done, waiting included. Clients give a tool call 60 s. */
  timeoutMs: 30_000,
  /** JavaScript memory of one renderer. */
  heapMb: 1536,
  /** All memory of one renderer, native code included (watched on Linux). */
  memoryMb: 2048,
  /** Scripts drawing at once; and waiting. Any more are refused in words. */
  maxRunning: 2,
  maxQueued: 6,
  /** An idle renderer stays up this long. */
  idleMs: 120_000,
  maxJobs: 50,
} as const;

export type ViewRenderLimits = { readonly [K in keyof typeof VIEW_RENDER_LIMITS]: number };

export interface RenderViewsOptions extends RenderScriptRequestsOptions {
  /** Aborts when nobody waits for the pictures any more. */
  readonly signal?: AbortSignal;
  /** Words for the pictures left out, when some were made. With none made, the call rejects with them. */
  readonly onNote?: (words: string) => void;
}

/** Elements sent in one message: a few milliseconds of the server's thread, then it answers others. */
const PIECE = 500;
const MEMORY_WATCH_MS = 250;
const PIPE_CLOSED_MS = 2000;
const SMALLER = "Draw less in one picture: a tighter 3D crop box, linkedModels: false, or fewer elements in the view.";

interface Renderer {
  readonly child: ChildProcess;
  jobs: number;
  readonly stderr: ReturnType<typeof viewStderr>;
  idle?: NodeJS.Timeout;
}

interface Waiting {
  readonly start: () => void;
}

/** Memory a process holds now, MB; null where the system doesn't say. */
function residentMb(pid: number | undefined): number | null {
  if (process.platform !== "linux" || pid === undefined) return null;
  try {
    const kb = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    return kb === undefined ? null : Number(kb) / 1024;
  } catch {
    return null; // It ended as we looked.
  }
}

/** Let the server answer whatever arrived meanwhile. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

export class ViewRenderers {
  private readonly limits: ViewRenderLimits;
  private readonly idle: Renderer[] = [];
  private readonly queue: Waiting[] = [];
  private running = 0;

  /** `start` begins one renderer (tests stand in for it). */
  constructor(limits: Partial<ViewRenderLimits> = {}, private readonly start: (heapMb: number) => ChildProcess = startRenderProcess) {
    this.limits = { ...VIEW_RENDER_LIMITS, ...limits };
  }

  stats(): { readonly running: number; readonly waiting: number; readonly idle: number } {
    return { running: this.running, waiting: this.queue.length, idle: this.idle.length };
  }

  /** `renderScriptRequests` in a process apart, within the limits. */
  async render(model: ModelState, requests: readonly ScriptRenderRequest[], opts: RenderViewsOptions = {}): Promise<readonly ScriptRenderedImage[]> {
    if (requests.length === 0) return [];
    const asked = Date.now();
    const deadline = asked + this.limits.timeoutMs;
    const queuedMs = await this.turn(deadline, opts.signal);
    const late = lateDrawing(this.limits.timeoutMs, queuedMs);
    try {
      if (!opts.loadBackgrounds) return await this.draw(model, requests, opts, deadline, late);
      // Loading a hosted plan can open several linked files. It takes the
      // same turn and time as drawing, even when a loader is slow to stop.
      const load = opts.loadBackgrounds;
      const timeout = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const stopped = () => new RenderJobError(opts.signal?.aborted ? STOPPED : late);
      if (signal.aborted || Date.now() >= deadline) throw stopped();
      const backgrounds = await new Promise<ViewBackgrounds>((resolve, reject) => {
        const stop = () => reject(stopped());
        signal.addEventListener("abort", stop, { once: true });
        renderBackgrounds(model, requests, { ...opts, loadBackgrounds: views => load(views, signal) })
          .then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
      });
      if (signal.aborted || Date.now() >= deadline) throw stopped();
      return await this.draw(model, requests, { ...opts, backgrounds }, deadline, late);
    } finally {
      this.running -= 1;
      this.queue.shift()?.start();
    }
  }

  /** Ends every idle renderer; one that is drawing ends with its job. */
  close(): void {
    for (const r of this.idle.splice(0)) this.end(r);
  }

  /** Count only time in the queue. Resuming an immediate grant can itself take a tick. */
  private async turn(deadline: number, signal: AbortSignal | undefined): Promise<number> {
    if (signal?.aborted) throw new RenderJobError(STOPPED);
    if (this.running < this.limits.maxRunning) {
      this.running += 1;
      return 0;
    }
    if (this.queue.length >= this.limits.maxQueued) {
      throw new RenderJobError(`The server is drawing ${this.running} other scripts' pictures and ${this.queue.length} more are waiting, as many as it takes. Run the script again in a minute.`);
    }
    const queuedAt = Date.now();
    return new Promise<number>((resolve, reject) => {
      const settle = (fn: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const at = this.queue.indexOf(waiting);
        if (at >= 0) this.queue.splice(at, 1);
        fn();
      };
      const waiting: Waiting = {
        start: () => {
          this.running += 1;
          const waited = Date.now() - queuedAt;
          settle(() => resolve(waited));
        },
      };
      const onAbort = () => settle(() => reject(new RenderJobError(STOPPED)));
      const timer = setTimeout(() => settle(() => reject(new RenderJobError(`The server was busy with other pictures for ${seconds(this.limits.timeoutMs)}, so none were drawn. Run the script again in a minute.`))), deadline - Date.now());
      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(waiting);
    });
  }

  private async draw(model: ModelState, requests: readonly ScriptRenderRequest[], opts: RenderViewsOptions, deadline: number, late: string): Promise<readonly ScriptRenderedImage[]> {
    const { signal } = opts;
    const renderer = this.take();
    const { child } = renderer;
    const images: (ScriptRenderedImage | undefined)[] = [];
    const answered = new Set<number>();
    const refused: string[] = [];

    // Resolves with why the job ended early, or null when the renderer went through every request.
    const early = await new Promise<string | null>((resolve) => {
      let settled = false;
      const finish = (why: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(memory);
        signal?.removeEventListener("abort", onAbort);
        child.off("message", onMessage).off("close", onClose).off("error", onError);
        resolve(why);
      };
      const onAbort = () => finish(STOPPED);
      const onError = (err: Error) => finish(`The view renderer couldn't be reached: ${err.message}.`);
      // An exit can precede the last bytes on stderr. Close waits for the pipes too.
      const onClose = (code: number | null, by: NodeJS.Signals | null) => {
        if (renderer.stderr.exhausted) return finish(`The drawing ran out of memory and was stopped. ${SMALLER}`);
        if (by === "SIGKILL") return finish(`The system stopped the view renderer (SIGKILL), possibly because of memory pressure. ${SMALLER}`);
        finish(`The view renderer stopped early (${by ?? `exit ${code}`}).`);
      };
      const onMessage = (message: ViewRenderAnswer) => {
        if ("done" in message) return finish(null);
        if ("failed" in message) return finish(message.failed);
        answered.add(message.index);
        if ("image" in message) images[message.index] = { ...message.image, png: Buffer.from(message.image.png) };
        else if (message.refused) refused.push(message.refused);
      };
      const timer = setTimeout(() => finish(late), Math.max(0, deadline - Date.now()));
      const memory = setInterval(() => {
        if ((residentMb(child.pid) ?? 0) > this.limits.memoryMb) finish(`The drawing used more than ${this.limits.memoryMb.toLocaleString("en-US")} MB of memory and was stopped. ${SMALLER}`);
      }, MEMORY_WATCH_MS);
      child.on("message", onMessage).on("close", onClose).on("error", onError);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) return onAbort();
      // A renderer that dies closes its pipe a moment before its exit says why: let the pipes drain first.
      this.send(child, model, requests, opts, () => settled).catch((err: Error) => setTimeout(() => onError(err), PIPE_CLOSED_MS));
    });

    if (early === null) this.keep(renderer);
    else this.end(renderer);
    if (early === STOPPED) throw new RenderJobError(STOPPED);
    const made = images.filter((im) => im !== undefined);
    const left = requests.filter((_, i) => !answered.has(i));
    const notes = [...refused, ...(early === null ? [] : [left.length > 0 && made.length > 0 ? `${early} Not drawn: ${left.map((r) => r.label).join(", ")}.` : early])];
    if (notes.length > 0) {
      if (made.length === 0) throw new RenderJobError(notes.join(" "));
      opts.onNote?.(notes.join(" "));
    }
    return made;
  }

  /** The model in pieces, each taken by the renderer before the next is made. */
  private async send(child: ChildProcess, model: ModelState, requests: readonly ScriptRenderRequest[], opts: RenderViewsOptions, stopped: () => boolean): Promise<void> {
    const post = (message: ViewRenderInput) => new Promise<void>((resolve, reject) => {
      child.send(message, (err) => (err ? reject(err) : resolve()));
    });
    const { elements, ...rest } = model;
    const linked = opts.linked3d ?? [];
    await post({
      job: {
        model: rest,
        requests,
        linked: linked.map(({ elements: _elements, ...source }) => source),
        backgrounds: opts.backgrounds ?? {},
        fonts: { ...(opts.fontFiles ? { fontFiles: opts.fontFiles } : {}), ...(opts.fontDirs ? { fontDirs: opts.fontDirs } : {}) },
        addOns: modelStatePackSet(model)?.packs.map((p) => `${p.manifest.id}@${p.manifest.version}`) ?? [],
      },
    });
    if (stopped()) return;
    const rows = elementEntries(elements);
    for (let at = 0; at < rows.length && !stopped(); at += PIECE) {
      await post({ elements: rows.slice(at, at + PIECE).map(([, el]) => el) });
      await breathe();
    }
    for (const [source, { elements: all }] of linked.entries()) {
      for (let at = 0; at < all.length && !stopped(); at += PIECE) {
        await post({ source, linkedElements: all.slice(at, at + PIECE).map(contextOf) });
        await breathe();
      }
    }
    if (stopped()) return;
    for (const digest of meshFileDigestsOf(elements)) {
      if (stopped()) return;
      const mesh = meshFileBodies.exactMesh(digest);
      if (!mesh) continue;
      await post({ digest, meshFile: encodeMeshFile(mesh.positions, mesh.indices) });
      await breathe();
    }
    if (!stopped()) await post({ draw: true });
  }

  private take(): Renderer {
    const warm = this.idle.pop();
    if (warm) {
      clearTimeout(warm.idle);
      held(warm.child, true);
      warm.jobs += 1;
      return warm;
    }
    const child = this.start(this.limits.heapMb);
    const renderer: Renderer = { child, jobs: 1, stderr: viewStderr(child.stderr, this.limits.heapMb) };
    // One that ends while idle must not be handed the next job.
    renderer.child.on("exit", () => this.forget(renderer)).on("error", () => this.forget(renderer));
    return renderer;
  }

  private keep(renderer: Renderer): void {
    const { child } = renderer;
    if (!child.connected || renderer.jobs >= this.limits.maxJobs || (residentMb(child.pid) ?? 0) > this.limits.memoryMb / 2) return this.end(renderer);
    held(child, false);
    renderer.idle = setTimeout(() => this.end(renderer), this.limits.idleMs).unref();
    this.idle.push(renderer);
  }

  private forget(renderer: Renderer): void {
    clearTimeout(renderer.idle);
    const at = this.idle.indexOf(renderer);
    if (at >= 0) this.idle.splice(at, 1);
  }

  private end(renderer: Renderer): void {
    this.forget(renderer);
    held(renderer.child, false);
    renderer.child.kill("SIGKILL");
  }
}

/** Why a job ran out of time: the pictures themselves, or the wait for others'. */
const lateDrawing = (ms: number, waitedMs: number) => waitedMs > ms / 2
  ? `These pictures waited ${seconds(waitedMs)} of their ${seconds(ms)} for other scripts and were stopped. Run the script again in a minute.`
  : `The drawing ran past ${seconds(ms)} and was stopped. ${SMALLER}`;
const STOPPED = "The pictures were stopped: nobody was waiting for them any more.";
const seconds = (ms: number) => `${Number((ms / 1000).toFixed(ms < 10_000 ? 1 : 0))} s`;

/** Whether a renderer keeps this process running: while it draws, not while it idles. */
function held(child: ChildProcess, on: boolean): void {
  const pipes = [child, child.channel, child.stderr instanceof Socket ? child.stderr : null];
  for (const pipe of pipes) {
    if (on) pipe?.ref();
    else pipe?.unref();
  }
}

/** A linked element as 3D context reads it (`linked-3d.ts` in the kernel): never its triangles, which can be most of a linked model. */
function contextOf({ trianglesMm: _triangles, wallCuts: _cuts, ...el }: LinkedSurfaceElement): LinkedSurfaceElement {
  return el;
}

let shared: ViewRenderers | undefined;

/** `renderScriptRequests` in a process apart, with this server's one set of limits (`VIEW_RENDER_LIMITS`). */
export function renderViewsApart(model: ModelState, requests: readonly ScriptRenderRequest[], opts: RenderViewsOptions = {}): Promise<readonly ScriptRenderedImage[]> {
  return (shared ??= new ViewRenderers()).render(model, requests, opts);
}
