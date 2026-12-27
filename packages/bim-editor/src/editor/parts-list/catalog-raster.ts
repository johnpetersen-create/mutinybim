import { Vector3 } from 'three'
import type { catalogObjects, viewCamera } from './catalog-view'

// Thumbnail rendering and non-WebGL editing share the same depth-buffer pass.
export function drawTriangles(ctx: CanvasRenderingContext2D, vertices: number[], faces: number[]) {
  const {width:W,height:H} = ctx.canvas
  const image = ctx.createImageData(W, H)
  const depth = new Float32Array(W * H).fill(-Infinity)
  for (let i = 0; i < faces.length; i += 4) {
    const a = faces[i], b = faces[i + 1], c = faces[i + 2], rgb = faces[i + 3]
    if (a === undefined || b === undefined || c === undefined || rgb === undefined) break
    const x = vertices[a], y = vertices[a + 1], z = vertices[a + 2]
    const x2 = vertices[b], y2 = vertices[b + 1], z2 = vertices[b + 2]
    const x3 = vertices[c], y3 = vertices[c + 1], z3 = vertices[c + 2]
    if (x === undefined || y === undefined || z === undefined || x2 === undefined || y2 === undefined || z2 === undefined ||
      x3 === undefined || y3 === undefined || z3 === undefined) continue
    const bx = x2 - x, by = y2 - y, bz = z2 - z
    const cx = x3 - x, cy = y3 - y, cz = z3 - z
    const det = bx * cy - by * cx
    if (Math.abs(det) < 1e-7) continue
    const dx = (by * cz - bz * cy) / det, dy = (bz * cx - bx * cz) / det
    const light = 0.60 + 0.50 * (-0.43 * dx - 0.82 * dy + 0.37) / Math.hypot(dx, dy, 1)
    const color = [(rgb >> 16) * light, ((rgb >> 8) & 255) * light, (rgb & 255) * light, 255]
    const endY = Math.min(H-1,Math.max(y, y + by, y + cy)), endX = Math.min(W-1,Math.max(x, x + bx, x + cx))
    for (let row = Math.max(0,Math.ceil(Math.min(y, y + by, y + cy))); row <= endY; row++) {
      for (let col = Math.max(0,Math.ceil(Math.min(x, x + bx, x + cx))); col <= endX; col++) {
        const u = ((col - x) * cy - (row - y) * cx) / det
        const v = ((row - y) * bx - (col - x) * by) / det
        if (u < 0 || v < 0 || u + v > 1.00001) continue
        const k = row * W + col, d = z + bz * u + cz * v
        const drawn = depth[k]
        if (drawn === undefined || d < drawn) continue
        depth[k] = d
        image.data.set(color, k * 4)
      }
    }
  }
  for (let k = W; k < depth.length - W; k++) {
    const here = depth[k], left = depth[k - 1], right = depth[k + 1], above = depth[k - W], below = depth[k + W]
    if (here === undefined || left === undefined || right === undefined || above === undefined || below === undefined) continue
    if (here > Math.min(left, right, above, below) + 4) {
      image.data.set([42, 60, 66, 255], k * 4)
    }
  }
  ctx.putImageData(image, 0, 0)
}

export function renderSoftware(ctx: CanvasRenderingContext2D, model: ReturnType<typeof catalogObjects>, camera: ReturnType<typeof viewCamera>) {
  const vertices:number[] = [], faces:number[] = []
  const front = new Vector3(0,0,1).applyQuaternion(camera.cam.quaternion)
  for (const mesh of model.meshes) {
    const g = mesh.geometry
    const positions = g.getAttribute('position')
    const base = vertices.length
    for (let i=0; i<positions.count; i++) {
      const p = new Vector3().fromBufferAttribute(positions,i).add(mesh.position)
      vertices.push(...camera.project(p.toArray()),p.dot(front)/camera.mmPerPixel)
    }
    const index = (i:number) => base+3*(g.index ? g.index.getX(i) : i)
    const color = mesh.material.color.getHex()
    for (let i=0; i<(g.index?.count ?? positions.count); i+=3) faces.push(index(i),index(i+1),index(i+2),color)
    mesh.updateMatrixWorld()
  }
  drawTriangles(ctx,vertices,faces)
}
