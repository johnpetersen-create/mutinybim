// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile } from "node:fs/promises";
import type { Profiler } from "node:inspector";
import { Session } from "node:inspector/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { HubPositions } from "./soak-hub-positions";
import { now, tickMs, type Profile } from "./soak-workload";

const resolutionMs = 1;
const leadMs = 40;

function beginWindow(at: number) {
  const lag = monitorEventLoopDelay({ resolution: resolutionMs });
  lag.enable();
  const base = performance.eventLoopUtilization();
  const cpu = process.cpuUsage();
  const start = now();
  return () => {
    const end = now();
    const { user, system } = process.cpuUsage(cpu);
    const loop = performance.eventLoopUtilization(base);
    lag.disable();
    const wallMs = end - start;
    const q = (p: number) => lag.count ? lag.percentile(p) / 1e6 : null;
    return {
      startMs: start - at, endMs: end - at, wallMs,
      cpu: { userMs: user / 1000, systemMs: system / 1000, percent: wallMs > 0 ? (user + system) / (10 * wallMs) : null },
      eventLoopUtilization: loop.utilization,
      eventLoopLagMs: { resolutionMs, n: lag.count, p50: q(50), p95: q(95), p99: q(99), max: lag.count ? lag.max / 1e6 : null },
    };
  };
}

// Starting V8's sampler can block the hub for hundreds of milliseconds. Start
// it in the lead-in, then retain only samples inside the scheduled window.
// Profile timestamps are microseconds relative to V8's own monotonic clock.
export function timedProfile(profile: Profiler.Profile, fromMs: number, toMs: number): Profiler.Profile {
  if (!profile.samples || !profile.timeDeltas || profile.samples.length !== profile.timeDeltas.length)
    throw Error("V8 returned a profile without matching sample timestamps.");
  const startTime = profile.startTime + Math.round(fromMs * 1000);
  const endTime = Math.min(profile.endTime, profile.startTime + Math.round(toMs * 1000));
  const hits = new Map<number, number>();
  const samples: number[] = [], timeDeltas: number[] = [];
  let time = profile.startTime, last = startTime;
  for (const [i, id] of profile.samples.entries()) {
    time += profile.timeDeltas[i]!;
    if (time < startTime || time >= endTime) continue;
    samples.push(id);
    timeDeltas.push(time - last);
    hits.set(id, 1 + (hits.get(id) ?? 0));
    last = time;
  }
  // Line totals have no timestamps, so omit them for nodes with discarded hits.
  const nodes = profile.nodes.map(node => {
    const hitCount = hits.get(node.id) ?? 0;
    return hitCount === node.hitCount ? node : { ...node, hitCount, positionTicks: undefined };
  });
  return { startTime, endTime, nodes, samples, timeDeltas };
}

export async function createHubMeter(reportPath: string | undefined, profilePath: string | undefined) {
  if (!reportPath || !isAbsolute(reportPath) || (profilePath && (!isAbsolute(profilePath) || resolve(reportPath) === resolve(profilePath))))
    throw Error("Set SOAK_HUB_REPORT and optional SOAK_CPU_PROFILE to distinct absolute file paths.");
  await mkdir(dirname(reportPath), { recursive: true });
  const inspector = profilePath ? new Session() : undefined;
  if (inspector && profilePath) {
    await mkdir(dirname(profilePath), { recursive: true });
    inspector.connect();
    await inspector.post("Profiler.enable");
    await inspector.post("Profiler.setSamplingInterval", { interval: 1000 });
  }

  const poses = new HubPositions();
  let at = 0, durationMs = 0;
  let startTimer: NodeJS.Timeout, endTimer: NodeJS.Timeout;
  let finishTimed: ReturnType<typeof beginWindow> | undefined;
  let finishDrain: ReturnType<typeof beginWindow> | undefined;
  let timed: ReturnType<ReturnType<typeof beginWindow>> | undefined;
  let drain: typeof timed;
  let profileError: unknown;
  let profiled: Promise<Profiler.Profile | undefined> | undefined;
  let profilerAtMs = 0, profilerReadyMs = 0;

  let startedBy: "timer" | "traffic" | undefined;
  function start(trigger: "timer" | "traffic") {
    // A burst of incoming WS callbacks can outrun the timer for seconds.
    // Whichever fires first starts measurement exactly once.
    if (finishTimed) return;
    startedBy = trigger;
    finishTimed = beginWindow(at);
  }

  function cut() {
    if (!finishTimed || timed) return;
    timed = finishTimed();
    finishDrain = beginWindow(at);
    profiled = inspector?.post("Profiler.stop").then(result => result.profile)
      .catch((error: unknown) => { profileError = error; return undefined; });
  }

  return {
    poses,
    arm(startAt: number, load: Profile) {
      at = startAt;
      durationMs = load.ticks * tickMs;
      poses.window(at, durationMs, load.people ?? 0, () => start("traffic"));
      startTimer = setTimeout(() => start("timer"), Math.ceil(at - leadMs - now()));
      endTimer = setTimeout(cut, Math.ceil(at + durationMs - now()));
      if (inspector) {
        profilerAtMs = now() - at;
        inspector.post("Profiler.start").then(() => { profilerReadyMs = now() - at; })
          .catch((error: unknown) => { profileError = error; });
      }
    },
    stop() {
      clearTimeout(startTimer);
      clearTimeout(endTimer);
      // The control marker can beat the deadline timer by a fraction of a millisecond.
      cut();
      drain = finishDrain?.();
    },
    async save(load: Profile) {
      const rawProfile = await profiled;
      inspector?.disconnect();
      if (profileError) throw profileError;
      if (!timed || !drain) throw Error("The run ended before the hub measurement window started.");
      const profile = rawProfile && timedProfile(rawProfile, -profilerAtMs, durationMs - profilerAtMs);
      if (profilePath && profile) await writeFile(profilePath, JSON.stringify(profile));
      const results = poses.report();
      await writeFile(reportPath, JSON.stringify({
        load, durationMs, pid: process.pid, node: process.version, profiled: Boolean(profile),
        cpuProfile: profile && { intervalUs: 1000, profilerReadyMs, samples: profile.samples?.length },
        notes: {
          window: "Milliseconds on the hub monotonic clock relative to scheduled start (split start marker + 1000 ms). Arrivals before 0 are warmup, [0, durationMs) timed, later arrivals drain. CPU and loop monitoring starts 40 ms early or on first traffic after arming, whichever fires first. Actual offsets are startMs/endMs.",
          cpu: "Process user plus system CPU divided by wall time. One full logical CPU is 100%. V8 sampling starts in the lead-in. Only samples in the scheduled [0, durationMs) window are retained. Positive profilerReadyMs indicates late startup. Drain includes profiler shutdown.",
          eventLoopLagMs: "Raw monitorEventLoopDelay sample intervals, including 1 ms resolution. Null indicates no samples.",
          frames: "All /sync message callbacks. Other includes non-walk frames. Malformed counts hub error replies. Uncounted frames were still pending at reporting. Unmatched fanouts had no matching ingress.",
          positions: "Compact SyncClient walk presence. Registrations are the first pose per connection, including reconnects. Compare all-window positions.n to walk.sendLagMs.n and fanouts to the sum of walk.clients messages.",
          samples: "Times are offsets from scheduled start. Queue runs from WS message callback to the per-socket promise turn. Handling includes conversion, classification and awaiting hub.handle. Finish, first and last send latencies start at the WS callback. Sends are measured just before socket.send, excluding transport and client work. Missing endpoints are null.",
        },
        ...results, timed: { ...timed, startedBy, ...results.timed }, drain: { ...drain, ...results.drain },
      }) + "\n");
    },
  };
}
