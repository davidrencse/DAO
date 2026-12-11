import type { Goal } from './api'
import { useStore } from '../state/store'

export const goalsKey = (date: string) => `dao.goals.${date}`
export const readGoals = (date: string): Goal[] => JSON.parse(localStorage.getItem(goalsKey(date)) ?? '[]')
export function writeGoals(date: string, goals: Goal[]) {
  localStorage.setItem(goalsKey(date), JSON.stringify(goals))
  useStore.getState().set({ goalsVersion: useStore.getState().goalsVersion + 1 })
}
export function addGoal(date: string, goal: Goal) {
  writeGoals(date, [...readGoals(date).filter((g) => g.id !== goal.id), goal])
}

const chosenKey = (date: string) => `dao.chosen.${date}`
export const readChosen = (date: string, scheduleId: string) => {
  const v = JSON.parse(localStorage.getItem(chosenKey(date)) ?? 'null')
  return v && v.scheduleId === scheduleId ? (v.index as number) : null
}
export const writeChosen = (date: string, scheduleId: string, index: number) => localStorage.setItem(chosenKey(date), JSON.stringify({ scheduleId, index }))
