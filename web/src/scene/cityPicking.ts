import * as THREE from 'three'
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh'

const inverse = new THREE.Matrix4()
const localRay = new THREE.Ray()

export function cityRaycast(this: THREE.Mesh, raycaster: THREE.Raycaster, intersects: THREE.Intersection[]) {
  const geometry = this.geometry
  if (geometry.drawRange.count === 0 || !geometry.index?.count) return
  inverse.copy(this.matrixWorld).invert()
  localRay.copy(raycaster.ray).applyMatrix4(inverse)
  if (!geometry.boundingBox) geometry.computeBoundingBox()
  if (!localRay.intersectsBox(geometry.boundingBox!)) return

  if (!geometry.boundsTree) {
    // Keep height-sorted indices intact, and include buildings revealed by later LOD changes.
    computeBoundsTree.call(geometry, {
      indirect: true,
      range: { start: 0, count: geometry.index!.count },
    })
  }
  const start = intersects.length
  acceleratedRaycast.call(this, raycaster, intersects)
  const { start: drawStart, count } = geometry.drawRange
  let write = start
  for (let i = start; i < intersects.length; i++) {
    const hit = intersects[i]
    const offset = (hit.faceIndex ?? -1) * 3
    if (offset >= drawStart && offset < drawStart + count) intersects[write++] = hit
  }
  intersects.length = write
}
