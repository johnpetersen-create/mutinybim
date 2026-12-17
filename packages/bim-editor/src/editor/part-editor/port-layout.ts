export function portLayout(projection: {width:number; height:number}, avoid?: readonly { x:number; y:number; halfWidth:number }[]) {
  // Keep markers reachable over the centre of a face (its resize grip)
  // and when several services share a projected point. Only the grip moves.
  const reserved = [...(avoid ?? [])]
  function spotFor(start: {left:number;top:number}) {
    const clear = (x: number, y: number) => reserved.every(r =>
      Math.abs(r.x - x) > r.halfWidth + 12 || Math.abs(r.y - y) > 25)
    let { left, top } = start
    if (!clear(left, top)) {
      for (let i = 0; i < 32; i++) {
        const radius = 32 * (1 + Math.floor(i / 8))
        const angle = Math.PI * i / 4
        const x = start.left + radius * Math.cos(angle)
        const y = start.top + radius * Math.sin(angle)
        if (x < 13 || x > projection.width - 13 || y < 13 || y > projection.height - 13 || !clear(x, y)) continue
        left = x
        top = y
        break
      }
    }
    reserved.push({ x: left, y: top, halfWidth: 13 })
    return { left, top }
  }
  return {spotFor,reserved}
}
