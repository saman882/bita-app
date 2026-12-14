import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { supabase, errText } from '../lib/supabase'
import { Icon, Spinner, Sheet, SearchBox, Empty, useToast } from '../components/ui'
import { fa, jDateLong, tehranIso, normalizeFa } from '../lib/fmt'
import { saveBlob } from '../lib/download'

const PAGE = 40
const MAX_MB = 25
const tf = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hour12: false })
const hhmm = (ts) => tf.format(new Date(ts))
const dayOf = (ts) => tehranIso(new Date(ts).getTime())
const sizeLabel = (b) => (b == null ? '' : b < 1024 * 1024 ? `${fa(Math.max(1, Math.round(b / 1024)))} کیلوبایت` : `${fa((b / 1048576).toFixed(1))} مگابایت`)
const mmss = (s) => { s = Math.max(0, Math.round(s || 0)); return fa(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`) }
const initial = (n) => (n || '؟').trim()[0]

/** Short preview of the last message for the thread list. */
export function previewOf(m) {
  if (!m) return 'هنوز پیامی نیست'
  if (m.deleted) return 'پیام حذف شد'
  const who = m.mine ? 'شما: ' : ''
  if (m.kind === 'voice') return `${who}🎤 پیام صوتی`
  if (m.kind === 'image') return `${who}🖼 تصویر`
  if (m.kind === 'file') return `${who}📎 ${m.file_name || 'فایل'}`
  return who + (m.body || '')
}

/* ------- signed URLs for private files (cached for the session) ------- */
const urlCache = new Map()
async function signedUrl(path) {
  const hit = urlCache.get(path)
  if (hit && hit.exp > Date.now()) return hit.url
  const { data, error } = await supabase.storage.from('chat').createSignedUrl(path, 3600)
  if (error) throw error
  urlCache.set(path, { url: data.signedUrl, exp: Date.now() + 3500e3 })
  return data.signedUrl
}
function useSigned(path) {
  const [url, setUrl] = useState(urlCache.get(path)?.url || null)
  useEffect(() => { let on = true; if (path) signedUrl(path).then((u) => on && setUrl(u)).catch(() => {}); return () => { on = false } }, [path])
  return url
}

/* ============================== Page ============================== */
export default function Chat({ me, onUnreadChange }) {
  const toast = useToast()
  const [threads, setThreads] = useState(null)
  const [people, setPeople] = useState([])
  const [openId, setOpenId] = useState(() => sessionStorage.getItem('chat-open') || null)
  const [picker, setPicker] = useState(false)
  const [q, setQ] = useState('')

  const load = useCallback(async () => {
    const [t, p] = await Promise.all([supabase.rpc('chat_threads_list'), supabase.rpc('chat_people')])
    if (t.error) return toast(errText(t.error), 'bad')
    setThreads(t.data || [])
    setPeople(p.data || [])
  }, [toast])
  useEffect(() => { load() }, [load])

  // New messages anywhere → refresh the list (App broadcasts realtime events)
  useEffect(() => {
    let tm
    const h = () => { clearTimeout(tm); tm = setTimeout(load, 250) }
    window.addEventListener('chat-msg', h)
    return () => { window.removeEventListener('chat-msg', h); clearTimeout(tm) }
  }, [load])

  useEffect(() => { if (openId) sessionStorage.setItem('chat-open', openId); else sessionStorage.removeItem('chat-open') }, [openId])

  const startWith = async (uid) => {
    setPicker(false)
    const { data, error } = await supabase.rpc('chat_open_direct', { p_user: uid })
    if (error) return toast(errText(error), 'bad')
    await load()
    setOpenId(data)
  }

  const names = useMemo(() => Object.fromEntries([[me.id, me.full_name], ...people.map((p) => [p.id, p.name])]), [people, me])
  const open = threads?.find((t) => t.id === openId)
  useEffect(() => { if (threads && openId && !open) setOpenId(null) }, [threads, openId, open])

  const list = (threads || []).filter((t) => !q || normalizeFa(t.title).includes(normalizeFa(q)))
  const others = people.filter((p) => !(threads || []).some((t) => t.other_id === p.id))

  return (
    <div className={`chat ${open ? 'has-open' : ''}`}>
      <section className="chat-list">
        <div className="chat-list-head">
          <h1>گفت‌وگو</h1>
          <button className="btn btn-primary btn-sm" onClick={() => setPicker(true)}><Icon name="plus" size={18} /><span>گفت‌وگوی جدید</span></button>
        </div>
        <SearchBox value={q} onChange={setQ} placeholder="جستجوی نام…" />
        {!threads ? <div className="page-center"><Spinner size={26} /></div> : (
          <div className="chat-threads">
            {list.map((t) => (
              <button key={t.id} className={`chat-thread ${t.id === openId ? 'on' : ''}`} onClick={() => setOpenId(t.id)}>
                <span className={`avatar ${t.is_all ? 'av-group' : ''}`}>{t.is_all ? <Icon name="users" size={20} /> : initial(t.title)}</span>
                <span className="grow">
                  <span className="chat-thread-top"><b>{t.title}</b>{t.last && <small className="muted">{dayOf(t.last.at) === tehranIso() ? hhmm(t.last.at) : jDateLong(dayOf(t.last.at)).split(' ').slice(1, 3).join(' ')}</small>}</span>
                  <span className="chat-thread-bot">
                    <small className="muted ellipsis">{t.is_all && t.last && !t.last.mine && !t.last.deleted ? `${t.last.sender}: ` : ''}{previewOf(t.last)}</small>
                    {t.unread > 0 && <span className="chat-badge">{fa(t.unread)}</span>}
                  </span>
                  {!t.is_all && t.other_role && <small className="chat-role">{t.other_role}</small>}
                </span>
              </button>
            ))}
            {list.length === 0 && <p className="muted center small">گفت‌وگویی پیدا نشد.</p>}
            {!q && others.length > 0 && (
              <>
                <p className="chat-sep">شروع گفت‌وگو با</p>
                {others.map((p) => (
                  <button key={p.id} className="chat-thread" onClick={() => startWith(p.id)}>
                    <span className="avatar">{initial(p.name)}</span>
                    <span className="grow"><b>{p.name}</b><small className="muted"> · {p.role}</small></span>
                    <Icon name="chat" size={18} className="muted" />
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </section>

      <section className="chat-pane">
        {open ? (
          <Thread key={open.id} thread={open} me={me} names={names} onBack={() => setOpenId(null)} onRead={() => { load(); onUnreadChange?.() }} />
        ) : (
          <div className="chat-empty"><Empty icon="chat" title="یک گفت‌وگو را انتخاب کنید" text="با هر کدام از همکارانی که حساب کاربری دارند، یا در «گروه همه» با همه با هم، پیام، فایل و پیام صوتی بفرستید." /></div>
        )}
      </section>

      <Sheet open={picker} onClose={() => setPicker(false)} title="گفت‌وگوی جدید">
        <PeoplePicker people={people} onPick={startWith} />
      </Sheet>
    </div>
  )
}

function PeoplePicker({ people, onPick }) {
  const [q, setQ] = useState('')
  const rows = people.filter((p) => !q || normalizeFa(p.name).includes(normalizeFa(q)))
  return (
    <div className="form">
      <SearchBox value={q} onChange={setQ} placeholder="نام همکار…" />
      <div className="chat-threads">
        {rows.map((p) => (
          <button key={p.id} className="chat-thread" onClick={() => onPick(p.id)}>
            <span className="avatar">{initial(p.name)}</span>
            <span className="grow"><b>{p.name}</b><br /><small className="muted">{p.role}</small></span>
            <Icon name="chev" size={18} className="muted flip" />
          </button>
        ))}
        {rows.length === 0 && <p className="muted center small">کسی پیدا نشد. فقط همکارانی که حساب کاربری فعال دارند اینجا هستند.</p>}
      </div>
    </div>
  )
}

/* ============================== Thread ============================== */
function Thread({ thread, me, names, onBack, onRead }) {
  const toast = useToast()
  const [msgs, setMsgs] = useState(null)
  const [more, setMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const box = useRef(null)
  const stick = useRef(true)
  const keepFrom = useRef(null)

  const markRead = useCallback(async () => { await supabase.rpc('chat_mark_read', { p_thread: thread.id }); onRead?.() }, [thread.id, onRead])

  useEffect(() => {
    let on = true
    supabase.from('chat_messages').select('*').eq('thread_id', thread.id).order('id', { ascending: false }).limit(PAGE).then(({ data, error }) => {
      if (!on) return
      if (error) return toast(errText(error), 'bad')
      setMsgs((data || []).reverse()); setMore((data || []).length === PAGE)
    })
    markRead()
    return () => { on = false }
  }, [thread.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // realtime: new + deleted messages
  useEffect(() => {
    const h = (e) => {
      const { type, row } = e.detail
      if (row.thread_id !== thread.id) return
      setMsgs((m) => {
        if (!m) return m
        if (type === 'INSERT') return m.some((x) => x.id === row.id) ? m : [...m, row]
        return m.map((x) => (x.id === row.id ? row : x))
      })
      if (type === 'INSERT' && row.sender_id !== me.id) markRead()
    }
    window.addEventListener('chat-msg', h)
    return () => window.removeEventListener('chat-msg', h)
  }, [thread.id, me.id, markRead])

  const loadOlder = async () => {
    if (!msgs?.length) return
    setLoadingMore(true)
    const { data } = await supabase.from('chat_messages').select('*').eq('thread_id', thread.id).lt('id', msgs[0].id).order('id', { ascending: false }).limit(PAGE)
    setLoadingMore(false)
    keepFrom.current = box.current.scrollHeight - box.current.scrollTop
    stick.current = false
    setMsgs((m) => [...(data || []).reverse(), ...m]); setMore((data || []).length === PAGE)
  }

  useLayoutEffect(() => {
    const el = box.current
    if (!el || !msgs) return
    if (keepFrom.current != null) { el.scrollTop = el.scrollHeight - keepFrom.current; keepFrom.current = null; return }
    if (stick.current) { el.scrollTop = el.scrollHeight; requestAnimationFrame(() => { if (stick.current) el.scrollTop = el.scrollHeight }) }
  }, [msgs])
  const onScroll = () => { const el = box.current; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120 }
  // Images/audio load after the first paint and make the list taller: stay pinned to the newest message.
  const inner = useRef(null)
  useEffect(() => {
    if (!inner.current || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight })
    ro.observe(inner.current); ro.observe(box.current)
    return () => ro.disconnect()
  }, [msgs === null])

  const add = (row) => { stick.current = true; setMsgs((m) => (m.some((x) => x.id === row.id) ? m : [...m, row])) }
  const del = async (m) => {
    if (!confirm('این پیام برای همه حذف شود؟')) return
    const { error } = await supabase.rpc('chat_delete_message', { p_id: m.id })
    if (error) return toast(errText(error), 'bad')
    if (m.file_path) supabase.storage.from('chat').remove([m.file_path])
    setMsgs((x) => x.map((y) => (y.id === m.id ? { ...y, deleted_at: new Date().toISOString(), body: null } : y)))
  }

  let lastDay = null, lastSender = null
  return (
    <div className="thread">
      <header className="thread-head">
        <button className="icon-btn thread-back" onClick={onBack} aria-label="بازگشت به فهرست"><Icon name="chev" size={22} /></button>
        <span className={`avatar ${thread.is_all ? 'av-group' : ''}`}>{thread.is_all ? <Icon name="users" size={20} /> : initial(thread.title)}</span>
        <div className="grow"><b>{thread.title}</b><small className="muted">{thread.is_all ? `${fa(thread.members)} عضو` : thread.other_role}</small></div>
      </header>
      <div className="thread-body" ref={box} onScroll={onScroll}>
        {!msgs ? <div className="page-center"><Spinner size={26} /></div> : (
          <div className="thread-inner" ref={inner}>
            {more && <button className="btn btn-ghost btn-sm thread-more" onClick={loadOlder} disabled={loadingMore}>{loadingMore ? <Spinner /> : 'پیام‌های قبلی'}</button>}
            {msgs.length === 0 && <p className="muted center small thread-hint">اولین پیام را بفرستید.</p>}
            {msgs.map((m) => {
              const d = dayOf(m.created_at)
              const sep = d !== lastDay; lastDay = d
              const mine = m.sender_id === me.id
              const showName = thread.is_all && !mine && (sep || lastSender !== m.sender_id)
              lastSender = m.sender_id
              return (
                <div key={m.id} className="msg-row-wrap">
                  {sep && <div className="day-sep"><span>{d === tehranIso() ? 'امروز' : jDateLong(d)}</span></div>}
                  <Bubble m={m} mine={mine} name={showName ? (names[m.sender_id] || 'کاربر حذف‌شده') : null} onDelete={() => del(m)} />
                </div>
              )
            })}
          </div>
        )}
      </div>
      <Composer thread={thread} me={me} onSent={add} />
    </div>
  )
}

function Bubble({ m, mine, name, onDelete }) {
  const [menu, setMenu] = useState(false)
  const deleted = !!m.deleted_at
  return (
    <div className={`msg ${mine ? 'mine' : ''} ${deleted ? 'deleted' : ''}`} onContextMenu={(e) => { if (mine && !deleted) { e.preventDefault(); setMenu(true) } }}>
      <div className="msg-bubble">
        {name && <b className="msg-name">{name}</b>}
        {deleted ? <span className="muted"><Icon name="trash" size={14} /> این پیام حذف شد</span> : (
          <>
            {m.kind === 'image' && <ImageMsg m={m} />}
            {m.kind === 'voice' && <VoiceMsg m={m} />}
            {m.kind === 'file' && <FileMsg m={m} />}
            {m.body && <p className="msg-text">{m.body}</p>}
          </>
        )}
        <span className="msg-meta">{hhmm(m.created_at)}</span>
      </div>
      {mine && !deleted && (
        <div className="msg-actions">
          {menu ? (
            <><button className="btn btn-danger btn-xs" onClick={() => { setMenu(false); onDelete() }}>حذف</button><button className="btn btn-ghost btn-xs" onClick={() => setMenu(false)}>نه</button></>
          ) : <button className="icon-btn sm" onClick={() => setMenu(true)} aria-label="حذف پیام"><Icon name="trash" size={15} /></button>}
        </div>
      )}
    </div>
  )
}

function ImageMsg({ m }) {
  const url = useSigned(m.file_path)
  return url ? <a href={url} target="_blank" rel="noopener noreferrer" className="msg-img"><img src={url} alt={m.file_name || 'تصویر'} loading="lazy" /></a> : <div className="msg-img ph"><Spinner /></div>
}
function VoiceMsg({ m }) {
  const url = useSigned(m.file_path)
  return (
    <div className="msg-voice">
      <Icon name="mic" size={18} />
      {url ? <audio controls preload="metadata" src={url} /> : <Spinner />}
      {m.duration_s != null && <small className="muted">{mmss(m.duration_s)}</small>}
    </div>
  )
}
function FileMsg({ m }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const get = async () => {
    setBusy(true)
    try {
      const { data, error } = await supabase.storage.from('chat').download(m.file_path)
      if (error) throw error
      await saveBlob(data, m.file_name || 'file')
    } catch (e) { toast(errText(e), 'bad') }
    setBusy(false)
  }
  return (
    <button className="msg-file" onClick={get} disabled={busy}>
      <span className="msg-file-ic">{busy ? <Spinner /> : <Icon name="download" size={18} />}</span>
      <span className="grow"><b dir="auto">{m.file_name}</b><small className="muted">{sizeLabel(m.file_size)}</small></span>
    </button>
  )
}

/* ============================== Composer ============================== */
const pickMime = () => {
  if (typeof MediaRecorder === 'undefined') return null
  for (const t of ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']) if (MediaRecorder.isTypeSupported?.(t)) return t
  return ''
}
const extOf = (name, mime) => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name || '')
  if (m) return m[1].toLowerCase()
  if (/mp4|m4a|aac/.test(mime)) return 'm4a'
  if (/ogg/.test(mime)) return 'ogg'
  if (/webm/.test(mime)) return 'webm'
  return 'bin'
}

function Composer({ thread, onSent }) {
  const toast = useToast()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [rec, setRec] = useState(null) // { start, mr, stream }
  const [sec, setSec] = useState(0)
  const [progress, setProgress] = useState('')
  const fileRef = useRef(null)
  const ta = useRef(null)

  useEffect(() => {
    if (!rec) return
    const t = setInterval(() => setSec((Date.now() - rec.start) / 1000), 250)
    return () => clearInterval(t)
  }, [rec])
  useEffect(() => () => rec?.stream.getTracks().forEach((t) => t.stop()), [rec])
  useLayoutEffect(() => { const el = ta.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 140) + 'px' } }, [text])

  const send = async (args) => {
    const { data, error } = await supabase.rpc('chat_send', { p_thread: thread.id, ...args })
    if (error) throw error
    onSent(data)
  }

  const sendText = async () => {
    const body = text.trim()
    if (!body || busy) return
    setBusy(true)
    try { await send({ p_kind: 'text', p_body: body }); setText('') } catch (e) { toast(errText(e), 'bad') }
    setBusy(false)
    ta.current?.focus()
  }

  const upload = async (blob, name, kind, extra = {}) => {
    const mime = blob.type || 'application/octet-stream'
    const path = `${thread.id}/${crypto.randomUUID()}.${extOf(name, mime)}`
    const { error } = await supabase.storage.from('chat').upload(path, blob, { contentType: mime, upsert: false })
    if (error) throw error
    await send({ p_kind: kind, p_file_path: path, p_file_name: name, p_file_size: blob.size, p_mime: mime, ...extra })
  }

  const onFiles = async (files) => {
    if (!files.length) return
    setBusy(true)
    let i = 0
    for (const f of files) {
      i++
      if (f.size > MAX_MB * 1048576) { toast(`«${f.name}» بزرگ‌تر از ${fa(MAX_MB)} مگابایت است`, 'bad'); continue }
      setProgress(files.length > 1 ? `ارسال ${fa(i)} از ${fa(files.length)}…` : 'در حال ارسال فایل…')
      try { await upload(f, f.name, f.type.startsWith('image/') ? 'image' : 'file', i === files.length && text.trim() ? { p_body: text.trim() } : {}) }
      catch (e) { toast(errText(e), 'bad') }
    }
    if (text.trim()) setText('')
    setProgress(''); setBusy(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  const startRec = async () => {
    const mime = pickMime()
    if (mime === null || !navigator.mediaDevices?.getUserMedia) return toast('ضبط صدا در این مرورگر پشتیبانی نمی‌شود', 'bad')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined)
      const chunks = []
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      mr.start(250)
      setSec(0)
      setRec({ start: Date.now(), mr, stream, chunks })
    } catch {
      toast('اجازهٔ دسترسی به میکروفون داده نشد. از تنظیمات مرورگر اجازه بدهید.', 'bad')
    }
  }
  const stopRec = (keep) => {
    const r = rec
    if (!r) return
    const dur = (Date.now() - r.start) / 1000
    r.mr.onstop = async () => {
      r.stream.getTracks().forEach((t) => t.stop())
      if (!keep) return
      if (dur < 0.8) return toast('پیام صوتی خیلی کوتاه بود', 'bad')
      const type = r.mr.mimeType || r.chunks[0]?.type || 'audio/webm'
      const blob = new Blob(r.chunks, { type })
      setBusy(true); setProgress('در حال ارسال پیام صوتی…')
      try { await upload(blob, `voice-${Date.now()}.${extOf('', type)}`, 'voice', { p_duration: Math.round(dur * 10) / 10 }) } catch (e) { toast(errText(e), 'bad') }
      setBusy(false); setProgress('')
    }
    r.mr.stop()
    setRec(null)
  }

  if (rec) {
    return (
      <div className="composer recording">
        <button className="icon-btn" onClick={() => stopRec(false)} aria-label="لغو ضبط"><Icon name="trash" size={20} /></button>
        <span className="rec-dot" /><b className="mono grow">{mmss(sec)}</b><span className="muted small">در حال ضبط…</span>
        <button className="send-btn" onClick={() => stopRec(true)} aria-label="ارسال پیام صوتی"><Icon name="send" size={20} /></button>
      </div>
    )
  }
  return (
    <div className="composer">
      {progress && <div className="composer-progress"><Spinner size={14} /> {progress}</div>}
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => onFiles([...e.target.files])} />
      <button className="icon-btn" onClick={() => fileRef.current?.click()} disabled={busy} aria-label="پیوست فایل"><Icon name="clip" size={21} /></button>
      <textarea ref={ta} className="input composer-input" rows={1} dir="auto" placeholder="پیام…" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(min-width: 900px)').matches) { e.preventDefault(); sendText() } }} />
      {text.trim() ? (
        <button className="send-btn" onClick={sendText} disabled={busy} aria-label="ارسال">{busy ? <Spinner /> : <Icon name="send" size={20} />}</button>
      ) : (
        <button className="send-btn mic" onClick={startRec} disabled={busy} aria-label="ضبط پیام صوتی">{busy ? <Spinner /> : <Icon name="mic" size={20} />}</button>
      )}
    </div>
  )
}
