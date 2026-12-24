import * as THREE from "three";
import { DEFAULT_WALKER_BODY, walkCheckpointReached, type Point3, type WalkCourse } from "@permitzip/bim-kernel";
import { kernelToScene, MM, sceneToKernel } from "./coords";
import type { Wardrobe } from "./walk-avatars";
import { avatar, type WalkPose } from "./walk-together";

const GUIDE_EYE_M = DEFAULT_WALKER_BODY.eyeHeightMm * MM;

/** A single local playthrough. Its guide has no connection, actor or presence. */
export class WalkCourseRun {
  readonly group = new THREE.Group();
  private readonly beacon = new THREE.Group();
  private readonly glow = new THREE.MeshBasicMaterial({ color: 0xffce42, toneMapped: false, side: THREE.DoubleSide });
  private readonly ring = new THREE.Mesh(new THREE.RingGeometry(.93, 1, 64), this.glow);
  private readonly diamond = new THREE.Mesh(new THREE.OctahedronGeometry(.14), this.glow);
  private readonly guide?: ReturnType<typeof avatar>;
  private readonly guidePosition = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly points: THREE.Vector3[];
  private previous: Point3 | undefined;
  private reached = 0;
  private guideIndex = 0;

  constructor(scene: THREE.Scene, private readonly course: WalkCourse, private readonly report: (reached: number) => void, wardrobe?: Wardrobe) {
    this.points = course.checkpoints.map(p => new THREE.Vector3(...kernelToScene(p.x, p.y, p.z)));
    this.group.visible = false;
    this.group.name = "Walk course";
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = .025;
    this.ring.scale.setScalar(course.radiusMm * MM);
    this.diamond.scale.y = 1.5;
    this.ring.raycast = this.diamond.raycast = () => {};
    this.beacon.add(this.ring, this.diamond);
    this.group.add(this.beacon);
    const first = this.points[0];
    if (first && course.guide) {
      const { x, y, z } = first;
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

  reset() {
    this.previous = undefined;
    this.reached = this.guideIndex = 0;
    const first = this.points[0];
    if (first) {
      this.beacon.visible = true;
      this.beacon.position.copy(first);
      this.guidePosition.copy(first);
      if (this.guide) this.guide.root.position.copy(first);
    }
    this.report(0);
  }

  step(foot: WalkPose | null, camera: THREE.Camera, dt: number) {
    const checkpoint = this.course.checkpoints[this.reached];
    const previous = this.previous;
    const current = foot ? { ...sceneToKernel(foot), z: foot.y / MM } : undefined;
    this.previous = current;
    if (!current || !checkpoint) return false;
    if (walkCheckpointReached(checkpoint, current, this.course.radiusMm, previous)) {
      this.report(++this.reached);
      const next = this.points[this.reached];
      if (!next) {
        this.beacon.visible = false;
        if (this.guide) this.guide.root.visible = false;
        return true;
      }
      this.beacon.position.copy(next);
    }

    this.diamond.rotation.y += dt * 1.8;
    this.diamond.position.y = (this.guide ? 2.55 : 1.35) + Math.sin(this.diamond.rotation.y) * .08;
    if (this.guide && this.course.guide) {
      // Follow each authored segment in order, even if the player gets ahead.
      const next = this.points[this.guideIndex + 1];
      const p = this.guidePosition;
      const d = this.direction;
      if (next && this.guideIndex < this.reached) {
        d.subVectors(next, p);
        const travel = dt * this.course.guide.speedMmPerSec * MM;
        if (d.lengthSq() <= travel * travel) {
          p.copy(next);
          this.guideIndex++;
        } else p.addScaledVector(d.normalize(), travel);
      } else {
        d.subVectors(camera.position, p);
      }
      this.guide.target = { ...this.guide.target, x: p.x, y: p.y, z: p.z, yaw: Math.atan2(-d.x, -d.z) };
      this.guide.step(dt, camera);
    }
    return true;
  }

  dispose() {
    this.group.removeFromParent();
    this.guide?.dispose();
    this.ring.geometry.dispose();
    this.diamond.geometry.dispose();
    this.glow.dispose();
  }
}
