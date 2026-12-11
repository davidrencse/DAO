import { useEffect, useRef } from 'react'
import { useStore } from '../state/store'
import { controlsHandle } from '../scene/CameraRig'
import { useAnchor } from '../scene/anchors'

export function NavWidget() {
  const needle = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let raf = 0
    const tick = () => {
      const c = controlsHandle.current
      if (c && needle.current) needle.current.style.transform = `rotate(${(c.azimuthAngle * 180) / Math.PI}deg)`
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  const c = () => controlsHandle.current
  return (
    <div className="nav" role="group" aria-label="Map navigation">
      <button aria-label="Zoom in" onClick={() => c()?.dolly(c()!.distance * 0.35, true)}>+</button>
      <button aria-label="Zoom out" onClick={() => c()?.dolly(-c()!.distance * 0.5, true)}>−</button>
      <button aria-label="Face north" className="nav__compass" onClick={() => c()?.rotateAzimuthTo(0, true)}><span ref={needle}>N</span></button>
      <button aria-label="Rotate left" onClick={() => c()?.rotate(Math.PI / 8, 0, true)}>↺</button>
      <button aria-label="Rotate right" onClick={() => c()?.rotate(-Math.PI / 8, 0, true)}>↻</button>
      <button aria-label="Tilt up" onClick={() => c()?.rotate(0, -0.15, true)}>⌃</button>
      <button aria-label="Tilt down" onClick={() => c()?.rotate(0, 0.15, true)}>⌄</button>
      <button aria-label="Top-down view" onClick={() => c()?.rotatePolarTo(0.05, true)}>2D</button>
    </div>
  )
}

export function InspectCard() {
  const inspect = useStore((s) => s.inspect)
  const ref = useAnchor(inspect?.x ?? 0, (inspect?.h ?? 0) + 2, inspect?.z ?? 0)
  if (!inspect) return null
  return (
    <div className="labels" style={{ pointerEvents: 'none' }}>
      <div ref={ref} className="anchor">
        <div className="inspect">
          <div className="inspect__row"><strong>{inspect.h.toFixed(1)} m</strong><span>{inspect.year ? `built ${inspect.year}` : 'year unknown'}</span><button aria-label="Close" onClick={() => useStore.getState().set({ inspect: null })}>×</button></div>
          <span className="muted num">BIN {inspect.bin} · ~{Math.max(1, Math.round(inspect.h / 3.6))} floors</span>
        </div>
      </div>
    </div>
  )
}
