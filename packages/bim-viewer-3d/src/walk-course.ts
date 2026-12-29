import * as THREE from "three";
import { bindWalkGame, DEFAULT_WALKER_BODY, WALK_COURSE_GUIDE, WALK_COURSE_WALKER, walkCourseGame, WalkGamePlay, type Point3, type WalkCourse } from "@permitzip/bim-kernel";
import { kernelToScene, MM, sceneToKernel } from "./coords";
import type { Wardrobe } from "./walk-avatars";
import { WalkBeacon } from "./walk-beacon";
import { avatar, type WalkPose } from "./walk-together";

const GUIDE_EYE_M = DEFAULT_WALKER_BODY.eyeHeightMm * MM;

/**
 * A single local playthrough. The rules are the kernel's: a course is a game
 * of places to reach in order. Its guide has no connection, actor or presence.
 */
export class WalkCourseRun {
  readonly group = new THREE.Group();
  private readonly marker: WalkBeacon;
  private readonly beacon: THREE.Group;
  private readonly guide?: ReturnType<typeof avatar>;
  private play: WalkGamePlay;
  private reached = 0;

  constructor(scene: THREE.Scene, private readonly course: WalkCourse, private readonly report: (reached: number) => void, wardrobe?: Wardrobe) {
    this.group.visible = false;
    this.group.name = "Walk course";
    this.marker = new WalkBeacon(course.radiusMm);
    this.beacon = this.marker.group;
    this.group.add(this.beacon);
    this.play = this.newPlay();
    const first = course.checkpoints[0];
    if (first && course.guide) {
      const [x, y, z] = kernelToScene(first.x, first.y, first.z);
      this.guide = avatar({
        id: "course-guide",
        name: `NPC · ${course.guide.name}`,
        pose: { x, y, z, yaw: 0, pitch: 0, eyeHeight: GUIDE_EYE_M, avatar: course.guide.avatar },
      }, 0, wardrobe);
      this.guide.root.name = "Course guide (NPC)";
      this.group.add(this.guide.root);
    }
    scene.add(this.group);
    this.reset();
  }

  /** However far a step went, everything on the way counts: a walker who jumped was `reset`. */
  private newPlay(): WalkGamePlay {
    const game = walkCourseGame(this.course);
    return new WalkGamePlay(game, bindWalkGame(game, {}), { people: [WALK_COURSE_WALKER], jumpMm: Infinity });
  }

  reset() {
    this.play = this.newPlay();
    this.reached = 0;
    const first = this.course.checkpoints[0];
    if (first) {
      this.beacon.visible = true;
      this.mark(first);
      if (this.guide) this.guide.root.position.copy(this.beacon.position);
    }
    this.report(0);
  }

  private mark(at: Point3): void {
    this.beacon.position.set(...kernelToScene(at.x, at.y, at.z));
  }

  step(foot: WalkPose | null, camera: THREE.Camera, dt: number, deferFrame = false) {
    const { play } = this;
    // Off the ground the course stands still, and picks up from where they land.
    const feet = foot ? new Map([[WALK_COURSE_WALKER, { ...sceneToKernel(foot), z: foot.y / MM }]]) : undefined;
    const playing = play.playing();
    const done = play.step(feet ? dt : 0, feet).some((e) => e.type === "done");
    if (!foot || !playing) return false;
    if (done) {
      this.report(++this.reached);
      const [next] = play.marks(WALK_COURSE_WALKER);
      if (!next) {
        this.beacon.visible = false;
        this.guide?.hide();
        return true;
      }
      this.mark(next.at);
    }

    // Measure to the current stop, including elevation so another storey stays visible.
    const at = this.beacon.position;
    this.marker.step(dt, this.guide ? 2.55 : 1.35, Math.hypot(foot.x - at.x, foot.y - at.y, foot.z - at.z));
    const guide = play.npc(WALK_COURSE_GUIDE);
    if (this.guide && guide) {
      const [x, y, z] = kernelToScene(guide.at.x, guide.at.y, guide.at.z);
      // On the way it looks ahead, and between stops at whoever it leads.
      const yaw = guide.walking ? Math.atan2(-guide.heading.x, guide.heading.y) : Math.atan2(x - camera.position.x, z - camera.position.z);
      this.guide.target = { ...this.guide.target, x, y, z, yaw };
      this.guide.step(dt, camera, null, deferFrame);
    }
    return true;
  }

  frame(camera: THREE.Camera): void {
    this.guide?.frame(camera);
  }

  dispose() {
    this.group.removeFromParent();
    this.guide?.dispose();
    this.marker.dispose();
  }
}
