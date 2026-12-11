import { useEffect, useState } from 'react'
import { addConnectedTask, editConnectedTask, connectedTodoistTasks, type TodoTask } from '../data/api'

export default function TodoList() {
  const [title, setTitle] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [saving, setSaving] = useState(false)
  const [tasks, setTasks] = useState<TodoTask[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [updated, setUpdated] = useState('')
  async function refresh() {
    setBusy(true); setError('')
    try {
      setTasks(await connectedTodoistTasks())
      setUpdated(new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }))
    } catch (e) {
      const detail = (e as { body?: { detail?: unknown } })?.body?.detail
      setError(typeof detail === 'string' ? detail : 'Could not load Todoist. Try refreshing.')
    } finally { setBusy(false) }
  }
  async function save(id?: string) {
    const value = (id ? editTitle : title).trim()
    if (!value || saving) return
    setSaving(true); setError('')
    try {
      if (id) await editConnectedTask(id, value)
      else await addConnectedTask(value)
      if (id) setEditing(null)
      else setTitle('')
      await refresh()
    } catch (e) {
      const detail = (e as { body?: { detail?: unknown } })?.body?.detail
      setError(typeof detail === 'string' ? detail : 'Could not save to Todoist. Try again.')
    } finally { setSaving(false) }
  }
  useEffect(() => { void refresh() }, [])
  return <section className="planner__sec todos" aria-label="Max’s Todoist">
    <header><h4>Max’s Todoist</h4><span className="muted num">{tasks.length} open</span></header>
    <form className="todos__add" onSubmit={e => { e.preventDefault(); void save() }}>
      <label className="sr-only" htmlFor="shared-task-title">New Todoist task</label>
      <input id="shared-task-title" name="task-title" autoComplete="off" maxLength={300} value={title} onChange={e => setTitle(e.target.value)} placeholder="New task…" />
      <button className="btn btn--primary" disabled={saving || !title.trim()}>{saving && !editing ? 'Adding…' : 'Add task'}</button>
    </form>
    <p className="note">Your connected project. Build your day to include these tasks.</p>
    <button className="btn todos__sync" disabled={busy} onClick={() => void refresh()}>{busy ? 'Refreshing Todoist…' : 'Refresh Todoist'}</button>
    {error && <p className="form__error" role="alert">{error}</p>}
    {!busy && !error && !tasks.length && <p className="note">No open tasks in this project.</p>}
    <ul className="todos__list">{tasks.map(task => <li key={task.id}><div className="todos__task"><div>
      {editing === task.id ? <form className="todos__add" onSubmit={e => { e.preventDefault(); void save(task.id) }}><input aria-label="Edit task title" maxLength={300} value={editTitle} onChange={e => setEditTitle(e.target.value)} /><button className="btn" disabled={saving || !editTitle.trim()}>Save</button><button type="button" className="link-btn" onClick={() => setEditing(null)}>Cancel</button></form> : <a className="todos__title" href={`https://app.todoist.com/app/task/${encodeURIComponent(task.external_id ?? task.id)}`} target="_blank" rel="noreferrer">{task.title}</a>}
      <button className="link-btn" disabled={saving} onClick={() => { setEditing(task.id); setEditTitle(task.title) }}>Edit task</button>
      <small>{task.due_on ? `Due ${task.due_on}` : 'No due date'} · 45 min planning estimate</small>
    </div></div></li>)}</ul>
    {updated && <p className="note" role="status">Updated {updated}. Task list refreshed.</p>}
  </section>
}
