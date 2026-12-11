import * as THREE from 'three'

type Rec = { i: number; p: number[][][] }

export async function loadNeighbors(x: number, z: number, exclude: Set<number>, tileSize = 500, radius = 90) {
  const tx = Math.floor(x / tileSize), tz = Math.floor(z / tileSize)
  const keys: string[] = []
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const cx = (tx + dx + 0.5) * tileSize, cz = (tz + dz + 0.5) * tileSize
    if (Math.abs(cx - x) < tileSize / 2 + radius && Math.abs(cz - z) < tileSize / 2 + radius) keys.push(`${tx + dx}_${tz + dz}`)
  }
  const rings: THREE.Vector2[][] = []
  await Promise.all(keys.map(async (k) => {
    const res = await fetch(`/data/tiles/${k}.json`).catch(() => null)
    if (!res?.ok) return
    const { b }: { b: Rec[] } = await res.json()
    for (const rec of b) {
      if (exclude.has(rec.i)) continue
      for (const poly of rec.p) {
        const r = poly[0]
        const pts: THREE.Vector2[] = []
        let near = false
        for (let i = 0; i < r.length; i += 2) {
          const p = new THREE.Vector2(r[i] / 10, r[i + 1] / 10)
          if (!near && Math.hypot(p.x - x, p.y - z) < radius) near = true
          pts.push(p)
        }
        if (near) rings.push(pts)
      }
    }
  }))
  return rings
}
