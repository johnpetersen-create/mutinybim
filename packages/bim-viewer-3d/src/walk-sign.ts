import * as THREE from "three";

const FONT = "500 34px system-ui, sans-serif";
const LINE_PX = 44;
const PAD_PX = 26;
const WIDTH_PX = 560;
const MAX_LINES = 5;

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const longer = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(longer).width > width) {
      lines.push(line);
      line = word;
    } else line = longer;
  }
  if (line) lines.push(line);
  return lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES - 1), `${lines[MAX_LINES - 1] ?? ""} …`] : lines;
}

/** Words standing in a walk, turned to whoever reads them. They come from a saved game, so they are painted as text and nothing else. */
export class WalkSign {
  readonly root = new THREE.Group();
  private readonly sprite: THREE.Sprite | null = null;
  private readonly aspect: number = 1;

  constructor(text: string, public left: number) {
    this.root.name = "Walk sign";
    const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.font = FONT;
    const lines = wrap(ctx, text, WIDTH_PX - 2 * PAD_PX);
    canvas.width = Math.min(WIDTH_PX, Math.ceil(Math.max(...lines.map((line) => ctx.measureText(line).width))) + 2 * PAD_PX);
    canvas.height = lines.length * LINE_PX + 2 * PAD_PX;
    // The same ground and ink as a walker's name tag.
    ctx.font = FONT;
    ctx.fillStyle = "rgba(13,23,37,0.92)";
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, 24);
    ctx.fill();
    ctx.fillStyle = "white";
    ctx.textBaseline = "middle";
    lines.forEach((line, i) => ctx.fillText(line, PAD_PX, PAD_PX + (i + 0.5) * LINE_PX, canvas.width - 2 * PAD_PX));
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    this.sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false, fog: false }));
    this.sprite.raycast = () => {};
    this.sprite.center.set(0.5, 0);
    this.aspect = canvas.width / canvas.height;
    this.root.add(this.sprite);
  }

  /** Hold it at a readable size however far off. False once its time is up. */
  step(seconds: number, camera: THREE.Camera): boolean {
    this.left -= seconds;
    this.frame(camera);
    return this.left > 0;
  }

  frame(camera: THREE.Camera): void {
    if (this.sprite) {
      const h = THREE.MathUtils.clamp(this.root.position.distanceTo(camera.position) * 0.05, 0.2, 1.1);
      this.sprite.scale.set(h * this.aspect, h, 1);
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    this.sprite?.material.map?.dispose();
    this.sprite?.material.dispose();
  }
}
