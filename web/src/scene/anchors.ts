import { useCallback, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'

export const anchors = new Map<HTMLElement, THREE.Vector3>()

export function useAnchor(x: number, y: number, z: number) {
  const el = useRef<HTMLElement | null>(null)
  const pos = useRef(new THREE.Vector3())
  pos.current.set(x, y, z)
  return useCallback((node: HTMLElement | null) => {
    if (el.current) anchors.delete(el.current)
    el.current = node
    if (node) { node.style.visibility = 'hidden'; anchors.set(node, pos.current) }
  }, [])
}

const v = new THREE.Vector3()

export function Projector() {
  const camera = useThree((s) => s.camera)
  const size = useThree((s) => s.size)
  useFrame(() => {
    for (const [el, p] of anchors) {
      v.copy(p).project(camera)
      const behind = v.z > 1 || v.z < -1
      const x = (v.x * 0.5 + 0.5) * size.width, y = (-v.y * 0.5 + 0.5) * size.height
      const off = behind || x < -200 || x > size.width + 200 || y < -200 || y > size.height + 200
      const visibility = off ? 'hidden' : 'visible'
      if (el.style.visibility !== visibility) el.style.visibility = visibility
      if (!off) {
        const transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
        if (el.style.transform !== transform) el.style.transform = transform
      }
    }
  })
  return null
}
