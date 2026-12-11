import { useEffect, useMemo, useRef } from 'react'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import { cityRaycast } from './cityPicking'
import { useStore } from '../state/store'
import { cameraState } from './cameraState'
import { makeCityMaterial, type CityUniforms } from './cityMaterial'
import type { TileBuffers } from './city.worker'
import CityWorker from './city.worker?worker'

type Tile = {
  key: string
  lod: 0 | 1
  group: THREE.Group
  mesh: THREE.Mesh
  solid: THREE.Mesh
  lines: THREE.LineSegments
  edgeEnds: Uint32Array
  local: CityUniforms
  ends: Uint32Array
  heights: Float32Array
  bins: Int32Array
  years: Uint16Array
  centers: Float32Array
  cx: number
  cz: number
  bytes: number
}

export const tileIndex = new Map<number, { key: string; idx: number; x: number; z: number; h: number }>()
const hideBins = new Set<number>()

export const groundMaterials = {
  street: new THREE.MeshBasicMaterial({ color: '#17181b', polygonOffset: true, polygonOffsetFactor: -1 }),
  bridge: new THREE.MeshStandardMaterial({ color: '#3a3d42', roughness: 0.85, side: THREE.DoubleSide }),
}

function lodMinHeight(d: number, lod: number) {
  if (!lod) return 0
  if (d < 1600) return 0
  if (d < 3200) return 7
  return 13
}

function countAbove(heights: Float32Array, min: number) {
  let lo = 0, hi = heights.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (heights[mid] >= min) lo = mid + 1; else hi = mid }
  return lo
}

function geometry(position: Float32Array, index: Uint32Array, flatUp: boolean) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(position, 3))
  g.setIndex(new THREE.BufferAttribute(index, 1))
  if (flatUp) {
    const n = new Int8Array(position.length)
    for (let i = 1; i < n.length; i += 3) n[i] = 127
    g.setAttribute('normal', new THREE.BufferAttribute(n, 3, true))
  } else g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

function disposeTile(t: Tile) {
  t.group.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose() })
  ;(t.mesh.material as THREE.Material).dispose()
  ;(t.solid.material as THREE.Material).dispose()
  t.solid.customDepthMaterial?.dispose()
}

function bufferBytes(value: unknown, seen = new Set<ArrayBufferLike>()): number {
  if (ArrayBuffer.isView(value)) {
    if (seen.has(value.buffer)) return 0
    seen.add(value.buffer)
    return value.buffer.byteLength
  }
  if (!value || typeof value !== 'object') return 0
  return Object.values(value).reduce((sum, child) => sum + bufferBytes(child, seen), 0)
}

export const edgeMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.5, depthWrite: false })

export default function City({ visible = true }: { visible?: boolean }) {
  const meta = useStore((s) => s.meta)
  const registry = useStore((s) => s.registry)
  const selectedId = useStore((s) => s.selectedId)
  const group = useRef<THREE.Group>(null!)
  const tiles = useRef(new Map<string, Tile>())
  const tileCache = useRef(new Map<string, Tile>())
  const cacheBytes = useRef(0)
  const pending = useRef(new Map<string, 0 | 1>())
  const workers = useRef<Worker[]>([])
  const rr = useRef(0)
  const lastCheck = useRef(0)
  const lastTarget = useRef(new THREE.Vector3())
  const hasTarget = useRef(false)
  const inbox = useRef<TileBuffers[]>([])
  const ingestRef = useRef<((t: TileBuffers) => void) | null>(null)
  const registryBins = useMemo(() => (registry ? [...registry.byBin.keys()] : []), [registry])

  const indexTile = (t: Tile) => t.bins.forEach((bin, idx) => tileIndex.set(bin, { key: t.key, idx, x: t.centers[idx * 2], z: t.centers[idx * 2 + 1], h: t.heights[idx] }))
  const unindexTile = (t: Tile) => t.bins.forEach((bin) => { if (tileIndex.get(bin)?.key === t.key) tileIndex.delete(bin) })
  const forgetTile = (t: Tile) => {
    if (tiles.current.has(t.key)) return
    unindexTile(t)
  }
  const rememberTile = (t: Tile) => {
    const cacheKey = `${t.key}:${t.lod}`
    const previous = tileCache.current.get(cacheKey)
    if (previous) { cacheBytes.current -= previous.bytes; disposeTile(previous) }
    if (t.bytes > 12 * 1024 * 1024) { disposeTile(t); forgetTile(t); return }
    tileCache.current.delete(cacheKey)
    tileCache.current.set(cacheKey, t)
    cacheBytes.current += t.bytes
    while (tileCache.current.size > 8 || cacheBytes.current > 48 * 1024 * 1024) {
      const oldestKey = tileCache.current.keys().next().value!
      const oldest = tileCache.current.get(oldestKey)!
      tileCache.current.delete(oldestKey)
      cacheBytes.current -= oldest.bytes
      disposeTile(oldest)
      forgetTile(oldest)
    }
  }


  useEffect(() => {
    hideBins.clear()
    const b = selectedId ? registry?.byId.get(selectedId) : null
    b?.geometry?.parts?.forEach((p) => hideBins.add(p.bin))
    for (const t of tiles.current.values()) applyHide(t)
  }, [selectedId, registry])

  const applyHide = (t: Tile) => {
    const hide: number[] = []
    t.bins.forEach((bin, idx) => { if (hideBins.has(bin)) hide.push(idx) })
    t.local.uHide.value = [...hide, -1, -1, -1, -1, -1, -1, -1, -1].slice(0, 8)
  }

  useEffect(() => {
    const onMessage = (e: MessageEvent<TileBuffers>) => { inbox.current.push(e.data) }
    const ingest = (t: TileBuffers) => {
      if (pending.current.get(t.key) !== t.lod) return
      pending.current.delete(t.key)
      const old = tiles.current.get(t.key)
      if (old) { group.current.remove(old.group); rememberTile(old) }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(t.position, 3))
      geo.setAttribute('normal', new THREE.BufferAttribute(t.normal, 3, true))
      geo.setAttribute('facade', new THREE.BufferAttribute(t.facade, 3))
      geo.setAttribute('bid', new THREE.BufferAttribute(t.bid, 1))
      geo.setIndex(new THREE.BufferAttribute(t.index, 1))
      geo.computeBoundingSphere()
      geo.computeBoundingBox()
      const solidGeo = new THREE.BufferGeometry()
      for (const name of ['position', 'normal', 'facade', 'bid']) solidGeo.setAttribute(name, geo.getAttribute(name))
      solidGeo.setIndex(new THREE.BufferAttribute(t.nyuIndex, 1))
      solidGeo.boundingSphere = geo.boundingSphere
      solidGeo.boundingBox = geo.boundingBox
      const opaque = makeCityMaterial(false)
      const local = opaque.local
      const ghost = makeCityMaterial(true, local)
      const mesh = new THREE.Mesh(geo, ghost.material)
      mesh.renderOrder = 1
      mesh.matrixAutoUpdate = false
      mesh.userData.tileKey = t.key
      const solid = new THREE.Mesh(solidGeo, opaque.material)
      solid.customDepthMaterial = opaque.depth
      solid.renderOrder = 2
      solid.matrixAutoUpdate = false
      solid.userData.tileKey = t.key
      const lineGeo = new THREE.BufferGeometry()
      lineGeo.setAttribute('position', new THREE.BufferAttribute(t.edges, 3))
      lineGeo.setAttribute('color', new THREE.BufferAttribute(t.edgeColors, 3))
      lineGeo.boundingSphere = geo.boundingSphere
      const lines = new THREE.LineSegments(lineGeo, edgeMaterial)
      lines.renderOrder = 3
      lines.matrixAutoUpdate = false
      lines.raycast = () => {}
      const tileGroup = new THREE.Group()
      tileGroup.add(solid, mesh, lines)
      if (t.streets.index.length) {
        const sm = new THREE.Mesh(geometry(t.streets.position, t.streets.index, true), groundMaterials.street)
        sm.matrixAutoUpdate = false
        sm.raycast = () => {}
        tileGroup.add(sm)
      }
      if (t.bridges.index.length) {
        const bm = new THREE.Mesh(geometry(t.bridges.position, t.bridges.index, false), groundMaterials.bridge)
        bm.matrixAutoUpdate = false
        bm.raycast = () => {}
        tileGroup.add(bm)
      }
      const [tx, tz] = t.key.split('_').map(Number)
      const size = meta!.tileSize
      const tile: Tile = { key: t.key, lod: t.lod, group: tileGroup, mesh, solid, lines, edgeEnds: t.edgeEnds, local, ends: t.ends, heights: t.heights, bins: t.bins, years: t.years, centers: t.centers, cx: (tx + 0.5) * size, cz: (tz + 0.5) * size, bytes: bufferBytes(t) }
      if (old) unindexTile(old)
      t.bins.forEach((bin, idx) => tileIndex.set(bin, { key: t.key, idx, x: t.centers[idx * 2], z: t.centers[idx * 2 + 1], h: t.heights[idx] }))
      applyHide(tile)
      mesh.raycast = cityRaycast
      if (t.nyuIndex.length) {
        solid.raycast = cityRaycast
      } else solid.raycast = () => {}
      tiles.current.set(t.key, tile)
      group.current.add(tileGroup)
    }
    ingestRef.current = ingest
    const pool = Array.from({ length: Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2)) }, () => new CityWorker())
    workers.current = pool
    pool.forEach((w) => w.addEventListener('message', onMessage))
    const root = group.current
    return () => {
      pool.forEach((w) => { w.removeEventListener('message', onMessage); w.terminate() })
      workers.current = []
      ingestRef.current = null
      inbox.current.length = 0
      pending.current.clear()
      tiles.current.forEach((t) => { root.remove(t.group); disposeTile(t) })
      tiles.current.clear()
      tileCache.current.forEach(disposeTile)
      tileCache.current.clear()
      cacheBytes.current = 0
      tileIndex.clear()
    }
  }, [meta])

  useFrame((state) => {
    if (group.current) group.current.visible = visible
    if (!meta || !visible) return
    const t0 = performance.now()
    while (inbox.current.length && ingestRef.current && performance.now() - t0 < 4) ingestRef.current(inbox.current.shift()!)
    const now = state.clock.elapsedTime
    const cam = state.camera.position
    const { hoveredId, selectedId: sel, registry: reg } = useStore.getState()
    const selBin = sel ? reg?.byId.get(sel)?.geometry?.bin : undefined
    const hovBin = hoveredId ? reg?.byId.get(hoveredId)?.geometry?.bin : undefined
    const s = selBin !== undefined ? tileIndex.get(selBin) : undefined
    const h = hovBin !== undefined ? tileIndex.get(hovBin) : undefined
    for (const t of tiles.current.values()) {
      const d = Math.hypot(cam.x - t.cx, cam.y, cam.z - t.cz)
      const n = countAbove(t.heights, lodMinHeight(d, t.lod))
      t.mesh.geometry.setDrawRange(0, n ? t.ends[n - 1] : 0)
      t.lines.geometry.setDrawRange(0, n ? t.edgeEnds[n - 1] : 0)
      t.local.uDetail.value = 1 - THREE.MathUtils.smoothstep(d, 1100, 2600)
      t.local.uSelected.value = s && s.key === t.key ? s.idx : -1
      t.local.uHover.value = h && h.key === t.key ? h.idx : -1
    }
    if (now - lastCheck.current < 0.08) return
    lastCheck.current = now
    const target = cameraState.target
    if (!hasTarget.current) {
      lastTarget.current.copy(target)
      hasTarget.current = true
    }
    const moveX = target.x - lastTarget.current.x
    const moveZ = target.z - lastTarget.current.z
    lastTarget.current.copy(target)
    const moveLength = Math.hypot(moveX, moveZ)
    const lead = Math.min(meta.tileSize * 2, moveLength * 0.45)
    const moveNX = moveLength ? moveX / moveLength : 0
    const moveNZ = moveLength ? moveZ / moveLength : 0
    // Keep close-up views focused on nearby tiles: a fixed 2.2 km high-detail
    // radius needlessly kept dozens of large meshes active while zoomed in.
    const radius = Math.max(1000, Math.min(cameraState.distance * 1.8, 16000))
    const fullRadius = Math.max(650, Math.min(cameraState.distance * 0.55, 3500))
    const size = meta.tileSize
    const wanted: [number, string, 0 | 1][] = []
    for (const key in meta.tiles) {
      const info = meta.tiles[key]
      const [tx, tz] = key.split('_').map(Number)
      const d = Math.hypot((tx + 0.5) * size - target.x, (tz + 0.5) * size - target.z)
      if (d > radius) continue
      const lod: 0 | 1 = d < fullRadius ? 1 : 0
      const have = tiles.current.get(key)
      if (have?.lod === lod || pending.current.get(key) === lod) continue
      if (lod === 0 && have?.lod === 1 && d < fullRadius * 1.3) continue
      if (lod === 0 && !info.lo && !info.n) continue
      const ahead = (tx + 0.5) * size - target.x
      const forward = (tz + 0.5) * size - target.z
      wanted.push([d - (ahead * moveNX + forward * moveNZ) * lead, key, lod])
    }
    wanted.sort((a, b) => a[0] - b[0])
    // Workers already parallelize tile generation; a short queue avoids
    // building a large burst of geometries during rapid camera movement.
    const budget = Math.max(0, 4 - pending.current.size)
    let requested = 0
    for (const [, key, lod] of wanted) {
      if (requested >= budget) break
      const cacheKey = `${key}:${lod}`
      const cached = tileCache.current.get(cacheKey)
      if (cached) {
        tileCache.current.delete(cacheKey)
        cacheBytes.current -= cached.bytes
        const old = tiles.current.get(key)
        if (old) {
          group.current.remove(old.group)
          tiles.current.delete(key)
          unindexTile(old)
          rememberTile(old)
        }
        tiles.current.set(key, cached)
        group.current.add(cached.group)
        applyHide(cached)
        indexTile(cached)
        continue
      }
      pending.current.set(key, lod)
      workers.current[rr.current++ % workers.current.length].postMessage({ key, url: `/data/tiles/${key}${lod ? '' : '.lo'}.json`, registryBins, lod })
      requested++
    }
    for (const t of tiles.current.values()) {
      if (Math.hypot(t.cx - target.x, t.cz - target.z) > radius * 1.5) {
        group.current.remove(t.group)
        tiles.current.delete(t.key)
        rememberTile(t)
      }
    }
    const st = useStore.getState()
    if (st.stats.tiles !== tiles.current.size) st.set({ stats: { ...st.stats, tiles: tiles.current.size } })
  })

  const pick = (e: ThreeEvent<PointerEvent | MouseEvent>) => {
    const tile = tiles.current.get(e.object.userData.tileKey)
    if (!tile || e.face == null) return null
    const bid = (e.object as THREE.Mesh).geometry.getAttribute('bid').getX(e.face.a)
    const building = useStore.getState().registry?.byBin.get(tile.bins[bid]) ?? null
    return { building, info: { bin: tile.bins[bid], h: tile.heights[bid], year: tile.years[bid], x: tile.centers[bid * 2], z: tile.centers[bid * 2 + 1] } }
  }

  return (
    <group
      ref={group}
      onPointerMove={(e) => {
        e.stopPropagation()
        const id = pick(e)?.building?.id ?? null
        if (useStore.getState().hoveredId !== id) useStore.getState().set({ hoveredId: id })
        document.body.style.cursor = id ? 'pointer' : ''
      }}
      onPointerOut={() => { useStore.getState().set({ hoveredId: null }); document.body.style.cursor = '' }}
      onClick={(e) => {
        e.stopPropagation()
        if (e.delta > 4) return
        const p = pick(e)
        if (p?.building) useStore.getState().select(p.building.id)
        else if (p) useStore.getState().set({ inspect: p.info })
      }}
    />
  )
}
