import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { AdaptiveDpr, PerformanceMonitor } from '@react-three/drei'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { useStore } from '../state/store'
import City from './City'
import Terrain from './Terrain'
import CameraRig from './CameraRig'
import HeroBuilding from './HeroBuilding'
import PhotoTiles from './PhotoTiles'
import { CampusRegions, DayRouteLayer, Markers } from './Overlays'
import { Projector } from './anchors'

const DAY_BG = '#141518'
const DUSK_BG = '#111215'

function Environment() {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl)
    const room = new RoomEnvironment()
    const target = pmrem.fromScene(room, 0.04)
    room.dispose()
    scene.environment = target.texture
    scene.environmentIntensity = 0.35
    return () => { scene.environment = null; target.dispose(); pmrem.dispose() }
  }, [gl, scene])
  return null
}

function Atmosphere() {
  const dusk = useStore((s) => s.dusk)
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    const c = new THREE.Color(dusk ? DUSK_BG : DAY_BG)
    scene.background = c
    scene.fog = new THREE.Fog(c, 4000, 16000)
  }, [dusk, scene])
  return null
}

function Stats() {
  const gl = useThree((s) => s.gl)
  const frames = useRef(0)
  const last = useRef(performance.now())
  useFrame(() => {
    frames.current++
    const now = performance.now()
    if (now - last.current > 1000) {
      const s = useStore.getState()
      const fps = Math.round((frames.current * 1000) / (now - last.current))
      if (s.perf) s.set({ stats: { ...s.stats, fps, triangles: gl.info.render.triangles, calls: gl.info.render.calls, geometries: gl.info.memory.geometries } })
      frames.current = 0
      last.current = now
    }
  })
  return null
}

function Lights({ sun }: { sun: React.RefObject<THREE.DirectionalLight | null> }) {
  const dusk = useStore((s) => s.dusk)
  return (
    <>
      <hemisphereLight args={['#dfe6f2', '#0b0c0e', dusk ? 0.8 : 1.1]} />
      <directionalLight
        ref={sun}
        color="#eef2fa"
        intensity={dusk ? 0.5 : 0.9}
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
      />
    </>
  )
}

export default function Scene() {
  const registry = useStore((s) => s.registry)
  const meta = useStore((s) => s.meta)
  const sun = useRef<THREE.DirectionalLight>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [degraded, setDegraded] = useState(false)
  const selectedId = useStore((s) => s.selectedId)
  const photoOn = useStore((s) => s.photo && !s.exploded && s.floor === null && !s.inside)
  const hero = useMemo(() => (selectedId ? registry?.byId.get(selectedId) ?? null : null), [registry, selectedId])

  useEffect(() => {
    const c = document.createElement('canvas')
    if (!c.getContext('webgl2')) setFailed('WebGL 2 is not available in this browser, so the 3D campus model cannot render.')
  }, [])

  if (failed) return <div className="webgl-fallback"><p className="eyebrow">Renderer unavailable</p><p>{failed}</p><p>Schedule, hours and facility data remain available in the panels.</p></div>

  return (
    <Canvas
      dpr={[1, degraded ? 1 : 1.5]}
      performance={{ min: 0.6, debounce: 250 }}
      camera={{ fov: 36, near: 2, far: 40000, position: [0, 15000, 3000] }}
      gl={{ antialias: true, powerPreference: 'high-performance', stencil: false }}
      onCreated={({ gl, scene, camera }) => {
        if (import.meta.env.DEV) Object.assign(window, { __three: { gl, scene, camera } })
        gl.toneMapping = THREE.ACESFilmicToneMapping
        gl.toneMappingExposure = 1.0
        gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); setFailed('The graphics context was lost. Reload to restore the 3D model.') })
      }}
      onPointerMissed={() => useStore.getState().set({ hoveredId: null })}
    >
      <PerformanceMonitor onDecline={() => setDegraded(true)} onIncline={() => setDegraded(false)} />
      <AdaptiveDpr pixelated={false} />
      <Atmosphere />
      <Environment />
      <Lights sun={sun} />
      <CameraRig sun={sun} />
      <Stats />
      <Projector />
      <Suspense fallback={null}>
        {meta && !photoOn && <Terrain />}
        {meta && registry && <City visible={!photoOn} />}
        {__PHOTO_TILES__ && <PhotoTiles visible={photoOn} />}
        {hero?.geometry && !photoOn && <HeroBuilding key={hero.id} building={hero} />}
        <CampusRegions />
        <Markers />
        <DayRouteLayer />
      </Suspense>
    </Canvas>
  )
}
