import { useEffect, useRef, useState } from 'react'
import { chatWithAdaption } from '../data/api'

type Message = { role: 'user' | 'assistant'; content: string }
export default function ChatWidget() {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([{ role: 'assistant', content: 'Hi, I’m Adapt. What would you like to work on?' }])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (open) input.current?.focus() }, [open])
  const close = () => { setOpen(false); toggle.current?.focus() }
  const bottom = useRef<HTMLDivElement>(null)
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest' }) }, [messages, busy, open])
  async function send() {
    if (!draft.trim() || busy) return
    const next = [...messages, { role: 'user' as const, content: draft.trim() }]
    setMessages(next); setDraft(''); setBusy(true); setError('')
    try {
      const result = await chatWithAdaption(next.slice(-20))
      setMessages([...next, { role: 'assistant', content: result.message }])
    } catch (e) {
      const detail = (e as { body?: { detail?: unknown } })?.body?.detail
      setError(typeof detail === 'string' ? detail : 'Could not send your message. Try again.')
      setMessages(messages); setDraft(next[next.length - 1].content)
    } finally { setBusy(false) }
  }
  return <aside className="adaption" aria-label="Adapt" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); close() } }}>
    {open && <section className="adaption__panel" id="adaption-chat" aria-label="Chat with Adapt">
      <header><strong>Adapt</strong><button aria-label="Close chat" onClick={close}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg></button></header>
      <p className="adaption__caption">every request makes me better</p>
      <div className="adaption__messages" role="log" aria-live="polite">{messages.map((m, i) => <div key={i} className={`adaption__message adaption__message--${m.role}`}><small>{m.role === 'user' ? 'You' : 'Adapt'}</small><p>{m.content}</p></div>)}{busy && <p role="status">Thinking…</p>}<div ref={bottom} /></div>
      {error && <p className="form__error" role="alert">{error}</p>}
      <form onSubmit={e => { e.preventDefault(); void send() }}><label className="sr-only" htmlFor="adaption-message">Message Adapt</label><input ref={input} name="chat-message" autoComplete="off" id="adaption-message" placeholder="Ask Adapt…" value={draft} maxLength={6000} onChange={e => setDraft(e.target.value)} /><button className="btn btn--primary" disabled={busy || !draft.trim()}>Send</button></form>
    </section>}
    <button ref={toggle} className="adaption__toggle" aria-expanded={open} aria-controls="adaption-chat" onClick={() => setOpen(!open)}><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M10 2.5 17 16H3L10 2.5Z" /><path d="M7 12h6" /></svg><span className="adaption__identity"><strong>Adapt</strong><small>every request makes me better</small></span></button>
  </aside>
}
