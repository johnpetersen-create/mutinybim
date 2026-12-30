/**
 * @mutinybim-bare-kernel Local viewer input and collision geometry.
 *
 * The body a view gives its walkers: what it leaves out is as before, and what
 * it says holds for walking, jumping, bouncing, climbing and flying alike.
 */
import * as THREE from "three";
import { bounceSpeedMps, type WalkProfile } from "@permitzip/bim-kernel";
import { DEFAULT_GAME_WALK_CONFIG, gameWalkConfig, GameWalkController } from "../src/game-walk";

const press = (code: string) => window.dispatchEvent(new KeyboardEvent("keydown", { code }));
const release = (code: string) => window.dispatchEvent(new KeyboardEvent("keyup", { code }));

function walkWith(profile: WalkProfile | undefined, body: (rig: { walk: GameWalkController; camera: THREE.PerspectiveCamera; run: (seconds: number) => number; tap: (gapMs?: number) => void }) => void, ledge = 0) {
  const block = (w: number, h: number, d: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial());
    mesh.position.set(0, y, z);
    return mesh;
  };
  const world = [block(200, 0.2, 200, -0.1, 0), ...(ledge ? [block(4, ledge, 3, ledge / 2, -2.6)] : [])];
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.set(0, 1.65, 0);
  const walk = new GameWalkController(profile && gameWalkConfig(profile));
  walk.start(camera, null, () => world);
  let at = 1000;
  const run = (seconds: number) => {
    let top = -Infinity;
    for (let i = 0; i < Math.round(seconds * 60); i++) { walk.step(1 / 60); top = Math.max(top, walk.pose()?.y ?? 0); }
    return top;
  };
  const tap = (gapMs = 1000) => {
    const event = new KeyboardEvent("keydown", { code: "Space", cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: (at += gapMs) });
    window.dispatchEvent(event);
    release("Space");
  };
  try { body({ walk, camera, run, tap }); } finally { for (const key of ["KeyW", "ShiftLeft"]) release(key); walk.stop(); }
}

it("leaves the walk as it was where a view says nothing", () => {
  expect(DEFAULT_GAME_WALK_CONFIG).toMatchObject({
    eyeHeightM: 1.65, crouchEyeHeightM: 1.15, walkSpeedMps: 3.2, sprintSpeedMps: 9.6, crouchSpeedMps: 1.7, collisionRadiusM: 0.32, maxStepUpM: 0.45, jumpSpeedMps: 3.6, gravityMps2: 9.81, ledgeM: 2.2, ladderSpeedMps: 1.4,
  });
  expect(gameWalkConfig({ gravityMmPerSec2: 1620 }).resolveHorizontal).toBeUndefined();
});

it("walks and sprints at the view's speeds, and doesn't sprint or change speed where it may not", () => {
  const far = (profile: WalkProfile, sprint: boolean) => {
    let gone = 0;
    walkWith(profile, ({ walk, camera, run }) => {
      walk.setSpeedScale(2);
      press("KeyW");
      if (sprint) press("ShiftLeft");
      run(1);
      const from = camera.position.z;
      run(1);
      gone = from - camera.position.z;
    });
    return gone;
  };
  const slow = { walkMmPerSec: 1000, sprintMmPerSec: 2000 };
  expect(far(slow, false)).toBeCloseTo(2, 1);
  expect(far(slow, true)).toBeCloseTo(4, 1);
  expect(far({ ...slow, abilities: { changeSpeed: false } }, false)).toBeCloseTo(1, 1);
  expect(far({ ...slow, abilities: { sprint: false } }, true)).toBeCloseTo(2, 1);
});

it("jumps higher in less gravity, and a bounce still throws to the height it names", () => {
  walkWith({ gravityMmPerSec2: 1620 }, ({ walk, run, tap }) => {
    tap();
    expect(run(5)).toBeCloseTo((3.6 * 3.6) / (2 * 1.62), 1);
    expect(walk.launch(bounceSpeedMps(2400, walk.gravityMmPerSec2()))).toBe(true);
    expect(run(5)).toBeCloseTo(2.4, 1);
  });
});

it("neither jumps nor flies where the view says not", () => {
  walkWith({ abilities: { jump: false } }, ({ walk, run, tap }) => {
    tap();
    expect(run(0.3)).toBeCloseTo(0);
    tap();
    tap(100);
    press("KeyW");
    run(0.2);
    expect(walk.standingAt()).toBeNull();
  });
  walkWith({ abilities: { fly: false } }, ({ walk, run, tap }) => {
    tap();
    tap(100);
    expect(run(2)).toBeLessThan(0.8);
    expect(walk.standingAt()?.y).toBeCloseTo(0);
  });
});

it("drops flight input when switching to a grounded view", () => {
  const grounded = gameWalkConfig({ abilities: { fly: false } });
  walkWith(undefined, ({ walk, tap, run }) => {
    tap();
    tap(100);
    press("KeyE");
    run(0.3);
    expect(walk.isSteering()).toBe(true);
    walk.setBody(grounded);
    expect(walk.isSteering()).toBe(false);
    release("KeyE");
    run(1);
    expect(walk.standingAt()?.y).toBeCloseTo(0);
  });
});

it("does not pair taps across a view that forbids flight", () => {
  walkWith(undefined, ({ walk, tap, run }) => {
    tap();
    walk.setBody(gameWalkConfig({ abilities: { fly: false } }));
    walk.setBody();
    tap(100);
    run(2);
    expect(walk.standingAt()?.y).toBeCloseTo(0);
  });
});

it("does not arm flight with a tap made while flight is unavailable", () => {
  walkWith({ abilities: { fly: false } }, ({ walk, tap, run }) => {
    tap();
    run(0.1);
    walk.setBody();
    tap(100);
    run(2);
    expect(walk.standingAt()).not.toBeNull();
    expect(walk.standingAt()?.y).toBeCloseTo(0);
    tap();
    tap(100);
    press("KeyE");
    try {
      expect(run(0.6)).toBeGreaterThan(1);
      expect(walk.standingAt()).toBeNull();
    } finally { release("KeyE"); }
  });
});

it("still climbs with a body of its own, unless the view says not", () => {
  const low = { eyeHeightMm: 1200, bandsMm: [50, 450, 1100], maxStepMm: 13 };
  const top = (profile: WalkProfile) => {
    let y = 0;
    walkWith(profile, ({ walk, run, tap }) => {
      press("KeyW");
      run(0.8);
      tap();
      run(2);
      y = walk.standingAt()?.y ?? 0;
    }, 1.1);
    return y;
  };
  expect(top(low)).toBeCloseTo(1.1, 2);
  expect(top({ ...low, abilities: { climb: false } })).toBeCloseTo(0, 2);
  expect(top({ ...low, ledgeMm: 700 })).toBeCloseTo(0, 2);
});
