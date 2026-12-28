import { drawTriangles } from './catalog-raster'

/** Draw into a small canvas and read back the color at a pixel. */
function draw(vertices: number[], faces: number[]) {
  const image = { data: new Uint8ClampedArray(20 * 20 * 4) }
  drawTriangles({
    canvas: { width: 20, height: 20 }, createImageData: () => image, putImageData: jest.fn(),
  } as unknown as CanvasRenderingContext2D, vertices, faces)
  return (x: number, y: number) => [...image.data.slice((y * 20 + x) * 4, (y * 20 + x) * 4 + 4)]
}

const square = (depth: number, from: number, to: number) => [from, from, depth, to, from, depth, to, to, depth, from, to, depth]
const red = 0xff0000, blue = 0x0000ff

test.each(['first', 'last'])('the nearer shape hides the farther one when it is drawn %s', order => {
  const far = [0, 3, 6, red, 0, 6, 9, red], near = [12, 15, 18, blue, 12, 18, 21, blue]
  const at = draw([...square(0, 2, 17), ...square(2, 6, 13)], order === 'last' ? [...far, ...near] : [...near, ...far])
  expect(at(9, 9)[0]).toBe(0)
  expect(at(9, 9)[2]).toBeGreaterThan(0)
  expect(at(4, 4)[0]).toBeGreaterThan(0)
  expect(at(4, 4)[2]).toBe(0)
  expect(at(0, 0)).toEqual([0, 0, 0, 0])
})

test('a deep step between surfaces gets an outline', () => {
  const at = draw([...square(0, 2, 17), ...square(40, 6, 13)], [0, 3, 6, red, 0, 6, 9, red, 12, 15, 18, blue, 12, 18, 21, blue])
  expect(at(6, 9)).toEqual([42, 60, 66, 255])
  expect(at(9, 9)).not.toEqual([42, 60, 66, 255])
})
