// SPDX-License-Identifier: Apache-2.0
/**
 * Client-side rate limiter and deadband for live 3D camera pose presence (#1521).
 *
 * - Moving updates are throttled to 10 Hz (`CAMERA_POSE_FLUSH_MS`) with a trailing send
 *   so the final resting camera pose always reaches collaborators.
 * - Sub-deadband jitter (< 1 mm position/target and < 0.5 deg look direction and < 0.1 deg fov,
 *   with no level/intent/pendingTargets change) is suppressed until the 15 s keepalive heartbeat.
 */
import {
  CAMERA_POSE_ANGLE_DEADBAND_DEG,
  CAMERA_POSE_FLUSH_MS,
  CAMERA_POSE_HEARTBEAT_MS,
  CAMERA_POSE_MOVE_DEADBAND_MM,
  CAMERA_POSE_TTL_MS,
  type CameraPresenceActivity,
} from "./protocol";

const COS_ANGLE_DEADBAND = Math.cos((CAMERA_POSE_ANGLE_DEADBAND_DEG * Math.PI) / 180);
const FOV_DEADBAND_DEG = 0.1;

function dist3(a: { readonly x: number; readonly y: number; readonly z: number }, b: { readonly x: number; readonly y: number; readonly z: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function lookDir(pose: Pick<CameraPresenceActivity, "position" | "target">): readonly [number, number, number] {
  const dx = pose.target.x - pose.position.x;
  const dy = pose.target.y - pose.position.y;
  const dz = pose.target.z - pose.position.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  return [dx / len, dy / len, dz / len];
}

function sameOptionalList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** True when `next` differs from `prev` past the position/direction/fov deadband or changed level/intent/targets. */
export function cameraPoseChanged(prev: CameraPresenceActivity, next: CameraPresenceActivity): boolean {
  if (prev.level !== next.level) return true;
  if (prev.intent?.phase !== next.intent?.phase || prev.intent?.summary !== next.intent?.summary) return true;
  if (!sameOptionalList(prev.pendingTargets, next.pendingTargets)) return true;
  if (Math.abs(prev.fov - next.fov) >= FOV_DEADBAND_DEG) return true;
  if (dist3(prev.position, next.position) >= CAMERA_POSE_MOVE_DEADBAND_MM) return true;
  if (dist3(prev.target, next.target) >= CAMERA_POSE_MOVE_DEADBAND_MM) return true;
  const [ax, ay, az] = lookDir(prev);
  const [bx, by, bz] = lookDir(next);
  const dot = ax * bx + ay * by + az * bz;
  return dot < COS_ANGLE_DEADBAND;
}

/** True when a received camera presence pose has aged past its TTL. */
export function isCameraPresenceExpired(updatedAt: number, ttlMs: number | undefined, now: number): boolean {
  return now - updatedAt > (ttlMs ?? CAMERA_POSE_TTL_MS);
}

export interface CameraPosePublisherOptions {
  /** Minimum interval between published camera poses while moving (default 100 ms = 10 Hz). */
  readonly minIntervalMs?: number;
  /** Keepalive interval while the camera stays still (default 15,000 ms). */
  readonly heartbeatMs?: number;
  /** Clock override for deterministic tests. */
  readonly now?: () => number;
}

/**
 * Rate-limits outgoing 3D camera poses (10 Hz while moving, deadband while still,
 * 15 s keepalive heartbeat so peers don't expire an open viewer before 30 s).
 */
export class CameraPosePublisher {
  private readonly minIntervalMs: number;
  private readonly heartbeatMs: number;
  private readonly now: () => number;
  private lastSent: CameraPresenceActivity | null = null;
  private lastSentAt = -Infinity;
  private queued: CameraPresenceActivity | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    private readonly emit: (activity: CameraPresenceActivity) => void,
    options: CameraPosePublisherOptions = {},
  ) {
    this.minIntervalMs = options.minIntervalMs ?? CAMERA_POSE_FLUSH_MS;
    this.heartbeatMs = options.heartbeatMs ?? CAMERA_POSE_HEARTBEAT_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /** Offer the viewer's current camera pose. Sends immediately when outside the rate window and deadband. */
  update(pose: CameraPresenceActivity): void {
    if (this.disposed) return;
    if (this.lastSent && !cameraPoseChanged(this.lastSent, pose)) return;
    const elapsed = this.now() - this.lastSentAt;
    if (elapsed >= this.minIntervalMs) {
      this.sendNow(pose);
      return;
    }
    this.queued = pose;
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        const pending = this.queued;
        this.queued = null;
        if (pending && !this.disposed && (!this.lastSent || cameraPoseChanged(this.lastSent, pending))) {
          this.sendNow(pending);
        }
      }, Math.max(0, this.minIntervalMs - elapsed));
      if (typeof this.flushTimer === "object" && "unref" in this.flushTimer) this.flushTimer.unref();
    }
  }

  /** True if at least one camera pose was published since construction or the last `clear()`. */
  hasPublished(): boolean {
    return this.lastSent !== null;
  }

  /** Stop timers and forget the last pose (e.g. when leaving 3D mode). */
  clear(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    this.flushTimer = null;
    this.heartbeatTimer = null;
    this.queued = null;
    this.lastSent = null;
    this.lastSentAt = -Infinity;
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private sendNow(pose: CameraPresenceActivity): void {
    this.queued = null;
    this.lastSent = pose;
    this.lastSentAt = this.now();
    this.emit(pose);
    this.armHeartbeat();
  }

  private armHeartbeat(): void {
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    if (this.disposed || this.heartbeatMs <= 0) return;
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      if (this.disposed || !this.lastSent) return;
      this.sendNow(this.lastSent);
    }, this.heartbeatMs);
    if (typeof this.heartbeatTimer === "object" && "unref" in this.heartbeatTimer) this.heartbeatTimer.unref();
  }
}
