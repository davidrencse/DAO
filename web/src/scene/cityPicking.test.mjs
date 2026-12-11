import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { cityRaycast } from './cityPicking.ts'

function mesh() {
  const m = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2, 8, 8, 8), new THREE.MeshBasicMaterial())
  m.geometry.computeBoundingBox()
  m.updateMatrixWorld()
  return m
}
const ray = (x = 0) => new THREE.Raycaster(new THREE.Vector3(x, 0, 10), new THREE.Vector3(0, 0, -1))
const hits = (m, r, fn = cityRaycast) => {
  const result = []
  fn.call(m, r, result)
  return result.sort((a, b) => a.distance - b.distance || a.faceIndex - b.faceIndex)
    .map(h => ({ face: h.faceIndex, distance: h.distance }))
}

test('missed tiles and empty draw ranges do not build picking indexes', () => {
  const m = mesh()
  assert.deepEqual(hits(m, ray(100)), [])
  assert.ok(!m.geometry.boundsTree)
  m.geometry.setDrawRange(0, 0)
  assert.deepEqual(hits(m, ray()), [])
  assert.ok(!m.geometry.boundsTree)
})

test('picking matches Three.js through transforms and changing LOD ranges without reordering indices', () => {
  const m = mesh()
  m.position.x = 5
  m.rotation.y = 0.3
  m.scale.set(2, 3, 1)
  m.updateMatrixWorld()
  const indices = m.geometry.index.array.slice()
  for (const [start, count] of [[0, 100], [0, indices.length], [300, 900], [0, 0]]) {
    m.geometry.setDrawRange(start, count)
    assert.deepEqual(hits(m, ray(5)), hits(m, ray(5), THREE.Mesh.prototype.raycast))
    assert.deepEqual(m.geometry.index.array, indices)
  }
  assert.ok(m.geometry.boundsTree)
})
