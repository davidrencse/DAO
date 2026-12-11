import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { CameraControls } from '@react-three/drei'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { CAMPUS_VIEWS } from '../geo'
import { cameraState } from './cameraState'
import { shared } from './cityMaterial'

const OVERVIEW_TARGET = new THREE.Vector3(250, 0, -600)
const PERSPECTIVE_FOV = 36
const ISO_FOV = 11

export default function CameraRig({ sun }: { sun: React.RefObject<THREE.DirectionalLight | null> }) {
  const controls = useRef<CameraControls>(null!)
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera
  const scene = useThree((s) => s.scene)
  const intent = useStore((s) => s.intent)
  const registry = useStore((s) => s.registry)
  const dayRoute = useStore((s) => s.dayRoute)
  const fovRef = useRef(PERSPECTIVE_FOV)

  useEffect(() => {
    const c = controls.current
    if (!c || !registry) return
    const smooth = !useStore.getState().reducedMotion
    c.smoothTime = intent.kind === 'reveal' ? 1.6 : 0.85
    const iso = useStore.getState().iso
    const fovScale = iso ? Math.tan((PERSPECTIVE_FOV * Math.PI) / 360) / Math.tan((ISO_FOV * Math.PI) / 360) : 1
    const look = (target: THREE.Vector3, distance: number, azimuth: number, polar: number, animate = smooth) => {
      const d = distance * fovScale
      const pos = new THREE.Vector3().setFromSphericalCoords(d, polar, azimuth).add(target)
      return c.setLookAt(pos.x, pos.y, pos.z, target.x, target.y, target.z, animate)
    }
    switch (intent.kind) {
      case 'reveal': {
        look(OVERVIEW_TARGET, 15000, 0.35, 0.05, false)
        const t = setTimeout(() => look(OVERVIEW_TARGET, 8200, 0.62, 0.92, smooth), 350)
        return () => clearTimeout(t)
      }
      case 'overview':
        look(OVERVIEW_TARGET, 8200, 0.62, 0.92)
        break
      case 'campus': {
        const v = CAMPUS_VIEWS[intent.campus]
        look(new THREE.Vector3(v.target[0], 0, v.target[1]), v.distance, c.azimuthAngle, 0.88)
        break
      }
      case 'building': {
        const b = registry.byId.get(intent.id)
        if (!b) break
        const h = b.geometry?.heightM ?? 20
        const isHero = b.model.kind === 'hero'
        const exploded = useStore.getState().exploded
        const floor = intent.floor
        const y = floor != null ? floor * 3.8 + 4 : exploded ? 22 : h * 0.45
        const dist = Math.max(isHero ? 105 : 140, h * 3.2) * (exploded ? 1.35 : 1)
        look(new THREE.Vector3(b.x, y, b.z), floor != null ? dist * 0.75 : dist, c.azimuthAngle, floor != null ? 0.72 : 1.05)
        break
      }
      case 'route': {
        const r = useStore.getState().dayRoute
        if (!r) break
        const legs = r.activeLeg != null ? [r.legs[r.activeLeg]] : r.legs
        const box = new THREE.Box3()
        legs.forEach((l) => l?.route.points.forEach(([x, yy, z]) => box.expandByPoint(new THREE.Vector3(x, yy, z))))
        if (box.isEmpty()) break
        box.expandByScalar(60)
        c.fitToBox(box, smooth, { paddingTop: 80, paddingBottom: 120, paddingLeft: 380, paddingRight: 420 })
        break
      }
    }
  }, [intent, registry])

  useEffect(() => { if (dayRoute && intent.kind === 'route') useStore.getState().fly({ kind: 'route' }) }, [dayRoute?.activeLeg])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea')) return
      if (e.key === 'Escape') {
        const s = useStore.getState()
        if (s.floor !== null) s.set({ floor: null })
        else if (s.exploded) s.set({ exploded: false })
        else if (s.selectedId) { s.select(null); if (s.campus) s.fly({ kind: 'campus', campus: s.campus }); else s.fly({ kind: 'overview' }) }
        else { s.set({ campus: null, level: 'city' }); s.fly({ kind: 'overview' }) }
      }
      if (e.key.toLowerCase() === 'p') useStore.getState().set({ perf: !useStore.getState().perf })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useFrame((_, dt) => {
    const c = controls.current
    if (!c) return
    const s = useStore.getState()
    const targetFov = s.iso ? ISO_FOV : PERSPECTIVE_FOV
    if (Math.abs(fovRef.current - targetFov) > 0.01) {
      const prev = fovRef.current
      const next = s.reducedMotion ? targetFov : prev + (targetFov - prev) * (1 - Math.exp(-dt * 3.5))
      const ratio = Math.tan((prev * Math.PI) / 360) / Math.tan((next * Math.PI) / 360)
      fovRef.current = Math.abs(next - targetFov) < 0.02 ? targetFov : next
      camera.fov = fovRef.current
      c.dollyTo(c.distance * ratio, false)
      camera.updateProjectionMatrix()
    }
    c.getTarget(cameraState.target)
    const effective = c.distance * Math.tan((camera.fov * Math.PI) / 360) / Math.tan((PERSPECTIVE_FOV * Math.PI) / 360)
    cameraState.distance = effective
    cameraState.position.copy(camera.position)
    const near = Math.max(0.5, c.distance * 0.004)
    if (Math.abs(camera.near - near) / near > 0.2) { camera.near = near; camera.far = Math.max(30000, c.distance * 6); camera.updateProjectionMatrix() }
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.near = effective * 1.6 + 1500
      scene.fog.far = effective * 4.5 + 9000
    }
    const light = sun.current
    if (light) {
      const span = THREE.MathUtils.clamp(effective * 0.85, 120, 7000)
      const t = cameraState.target
      light.position.set(t.x + span * 0.55, span * 1.1 + 200, t.z + span * 0.75)
      light.target.position.copy(t)
      light.target.updateMatrixWorld()
      const cam = light.shadow.camera as THREE.OrthographicCamera
      if (Math.abs(cam.right - span) / span > 0.1) {
        cam.left = cam.bottom = -span
        cam.right = cam.top = span
        cam.near = 1
        cam.far = span * 4 + 600
        cam.updateProjectionMatrix()
        light.shadow.bias = -0.0004
        light.shadow.normalBias = span * 0.0009
      }
    }
    const b = s.selectedId ? s.registry?.byId.get(s.selectedId) : null
    const isolate = s.level === 'building' && b ? 1 : 0
    if (b) shared.uFocus.value.set(b.x, b.z)
    shared.uIsolate.value += (isolate - shared.uIsolate.value) * (s.reducedMotion ? 1 : 1 - Math.exp(-dt * 3))
    shared.uIsolateRadius.value = b ? Math.max(70, (b.geometry?.heightM ?? 20) * 2.5) : 120
    shared.uDusk.value += ((s.dusk ? 1 : 0) - shared.uDusk.value) * (s.reducedMotion ? 1 : 1 - Math.exp(-dt * 2))
    shared.uNyu.value = s.layers.lots ? 1 : 0
  })

  return (
    <CameraControls
      ref={controls}
      makeDefault
      minDistance={20}
      maxDistance={26000}
      maxPolarAngle={Math.PI * 0.46}
      dollySpeed={0.6}
      draggingSmoothTime={0.12}
      dollyToCursor
    />
  )
}
