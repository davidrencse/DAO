import { useEffect, useMemo, useRef } from 'react'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh'
import { useStore } from '../state/store'
import { cameraState } from './cameraState'
import { makeCityMaterial, type CityUniforms } from './cityMaterial'
import type { TileBuffers } from './city.worker'
import CityWorker from './city.worker?worker'

type Tile = {
  key: string
  mesh: THREE.Mesh
  local: CityUniforms
  ends: Uint32Array
  heights: Float32Array
  bins: Int32Array
  centers: Float32Array
  cx: number
  cz: number
  bvh: boolean
}

export const tileIndex = new Map<number, { key: string; idx: number; x: number; z: number; h: number }>()
const HERO_BINS = new Set<number>()

function lodMinHeight(d: number) {
  if (d < 1600) return 0
  if (d < 3200) return 7
  if (d < 5500) return 13
  return 22
}

function countAbove(heights: Float32Array, min: number) {
  let lo = 0, hi = heights.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (heights[mid] >= min) lo = mid + 1; else hi = mid }
  return lo
}

export default function City({ heroBins }: { heroBins: number[] }) {
  const meta = useStore((s) => s.meta)
  const registry = useStore((s) => s.registry)
  const group = useRef<THREE.Group>(null!)
  const tiles = useRef(new Map<string, Tile>())
  const pending = useRef(new Set<string>())
  const workers = useMemo(() => Array.from({ length: Math.min(3, navigator.hardwareConcurrency || 2) }, () => new CityWorker()), [])
  const rr = useRef(0)
  const lastCheck = useRef(0)

  useEffect(() => {
    HERO_BINS.clear()
    heroBins.forEach((b) => HERO_BINS.add(b))
  }, [heroBins])

  const registryBins = useMemo(() => (registry ? [...registry.byBin.keys()] : []), [registry])

  useEffect(() => {
    const onMessage = (e: MessageEvent<TileBuffers>) => {
      const t = e.data
      pending.current.delete(t.key)
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(t.position, 3))
      geo.setAttribute('normal', new THREE.BufferAttribute(t.normal, 3, true))
      geo.setAttribute('facade', new THREE.BufferAttribute(t.facade, 3))
      geo.setAttribute('bid', new THREE.BufferAttribute(t.bid, 1))
      geo.setIndex(new THREE.BufferAttribute(t.index, 1))
      geo.computeBoundingSphere()
      geo.computeBoundingBox()
      const { material, depth, local } = makeCityMaterial()
      const mesh = new THREE.Mesh(geo, material)
      mesh.customDepthMaterial = depth
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.userData.tileKey = t.key
      const [tx, tz] = t.key.split('_').map(Number)
      const size = meta!.tileSize
      const tile: Tile = { key: t.key, mesh, local, ends: t.ends, heights: t.heights, bins: t.bins, centers: t.centers, cx: (tx + 0.5) * size, cz: (tz + 0.5) * size, bvh: false }
      const hide: number[] = []
      t.bins.forEach((bin, idx) => {
        tileIndex.set(bin, { key: t.key, idx, x: t.centers[idx * 2], z: t.centers[idx * 2 + 1], h: t.heights[idx] })
        if (HERO_BINS.has(bin)) hide.push(idx)
      })
      local.uHide.value = [...hide, -1, -1, -1, -1].slice(0, 4)
      mesh.raycast = function (raycaster, intersects) {
        if (!tile.bvh) { computeBoundsTree.call(geo); tile.bvh = true }
        acceleratedRaycast.call(this, raycaster, intersects)
      }
      tiles.current.set(t.key, tile)
      group.current.add(mesh)
      useStore.getState().set({ stats: { ...useStore.getState().stats, tiles: tiles.current.size } })
    }
    workers.forEach((w) => w.addEventListener('message', onMessage))
    return () => workers.forEach((w) => w.removeEventListener('message', onMessage))
  }, [workers, meta])

  useEffect(() => () => {
    workers.forEach((w) => w.terminate())
    tiles.current.forEach((t) => { t.mesh.geometry.dispose(); (t.mesh.material as THREE.Material).dispose(); t.mesh.customDepthMaterial?.dispose() })
  }, [workers])

  useFrame((state) => {
    if (!meta) return
    const now = state.clock.elapsedTime
    const cam = state.camera.position
    const { selectedId, hoveredId, registry: reg } = useStore.getState()
    const selBin = selectedId ? reg?.byId.get(selectedId)?.geometry?.bin : undefined
    const hovBin = hoveredId ? reg?.byId.get(hoveredId)?.geometry?.bin : undefined
    for (const t of tiles.current.values()) {
      const d = Math.hypot(cam.x - t.cx, cam.y, cam.z - t.cz)
      const geo = t.mesh.geometry
      const n = countAbove(t.heights, lodMinHeight(d))
      geo.setDrawRange(0, n ? t.ends[n - 1] : 0)
      t.local.uDetail.value = 1 - THREE.MathUtils.smoothstep(d, 1100, 2600)
      const s = selBin !== undefined ? tileIndex.get(selBin) : undefined
      const h = hovBin !== undefined ? tileIndex.get(hovBin) : undefined
      t.local.uSelected.value = s && s.key === t.key && !HERO_BINS.has(selBin!) ? s.idx : -1
      t.local.uHover.value = h && h.key === t.key ? h.idx : -1
    }
    if (now - lastCheck.current < 0.3) return
    lastCheck.current = now
    const target = cameraState.target
    const radius = Math.max(1400, cameraState.distance * 2.4)
    const size = meta.tileSize
    for (const key of Object.keys(meta.tiles)) {
      if (tiles.current.has(key) || pending.current.has(key)) continue
      const [tx, tz] = key.split('_').map(Number)
      const d = Math.hypot((tx + 0.5) * size - target.x, (tz + 0.5) * size - target.z)
      if (d > radius) continue
      pending.current.add(key)
      workers[rr.current++ % workers.length].postMessage({ key, url: `/data/tiles/${key}.json`, registryBins })
    }
    for (const t of tiles.current.values()) {
      const d = Math.hypot(t.cx - target.x, t.cz - target.z)
      if (d > radius * 1.7) {
        group.current.remove(t.mesh)
        t.mesh.geometry.dispose()
        ;(t.mesh.material as THREE.Material).dispose()
        t.mesh.customDepthMaterial?.dispose()
        t.bins.forEach((bin) => tileIndex.delete(bin))
        tiles.current.delete(t.key)
      }
    }
  })

  const pick = (e: ThreeEvent<PointerEvent | MouseEvent>) => {
    const tile = tiles.current.get(e.object.userData.tileKey)
    if (!tile || e.face == null) return null
    const bid = (e.object as THREE.Mesh).geometry.getAttribute('bid').getX(e.face.a)
    const bin = tile.bins[bid]
    const reg = useStore.getState().registry
    return { bin, building: reg?.byBin.get(bin) ?? null, idx: bid, tile }
  }

  return (
    <group
      ref={group}
      onPointerMove={(e) => {
        e.stopPropagation()
        const p = pick(e)
        const id = p?.building?.id ?? null
        if (useStore.getState().hoveredId !== id) useStore.getState().set({ hoveredId: id })
        document.body.style.cursor = id ? 'pointer' : ''
      }}
      onPointerOut={() => { useStore.getState().set({ hoveredId: null }); document.body.style.cursor = '' }}
      onClick={(e) => {
        e.stopPropagation()
        if (e.delta > 4) return
        const p = pick(e)
        if (p?.building) useStore.getState().select(p.building.id)
      }}
    />
  )
}
