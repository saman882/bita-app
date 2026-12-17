import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { supabase, errText } from '../lib/supabase'
import { Icon, Spinner, Sheet, SearchBox, Empty, Button, Field, useToast } from '../components/ui'
import { fa, jDateLong, tehranIso, normalizeFa } from '../lib/fmt'
import { saveBlob } from '../lib/download'
import { useAccess, can } from '../lib/access'
import { previewOf, STICKERS, stickerOf } from '../lib/chatFmt'

const PAGE = 40
const MAX_MB = 25
const COLS = 'id,thread_id,sender_id,kind,body,file_path,file_name,file_size,mime,duration_s,created_at,deleted_at'
const tf = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hour12: false })
const hhmm = (ts) => tf.format(new Date(ts))
const dayOf = (ts) => tehranIso(new Date(ts).getTime())
const sizeLabel = (b) => (b == null ? '' : b < 1024 * 1024 ? `${fa(Math.max(1, Math.round(b / 1024)))} کیلوبایت` : `${fa((b / 1048576).toFixed(1))} مگابایت`)
const mmss = (s) => { s = Math.max(0, Math.round(s || 0)); return fa(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`) }
const initial = (n) => (n || '؟').trim()[0]

export { previewOf } from '../lib/chatFmt'

/* ---------- session caches: reopening the chat or a thread is instant, then refreshed in the background ---------- */
const cache = { threads: null, people: null, msgs: new Map(), more: new Map() }

/* ---------- signed URLs for private files: batched into one request, cached for the session ---------- */
const urlCache = new Map()
const waiters = new Map()
let queue = new Set(), timer = null
function flushSign() {
  const paths = [...queue]; queue = new Set(); timer = null
  supabase.storage.from('chat').createSignedUrls(paths, 3600).then(({ data }) => {
    for (const r of data || []) {
      if (!r.signedUrl) continue
      urlCache.set(r.path, { url: r.signedUrl, exp: Date.now() + 3500e3 })
      for (const cb of waiters.get(r.path) || []) cb(r.signedUrl)
      waiters.delete(r.path)
    }
  })
}
function requestUrl(path, cb) {
  const hit = urlCache.get(path)
  if (hit && hit.exp > Date.now()) { cb(hit.url); return undefined }
  if (!waiters.has(path)) waiters.set(path, new Set())
  waiters.get(path).add(cb)
  queue.add(path)
  if (!timer) timer = setTimeout(flushSign, 25)
  return () => waiters.get(path)?.delete(cb)
}
function useSigned(path) {
  const [url, setUrl] = useState(() => urlCache.get(path)?.url || null)
  useEffect(() => (path ? requestUrl(path, setUrl) : undefined), [path])
  return url
}

/** Shrink large photos before upload (faster to send and to open on phones). */
async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 400 * 1024) return file
  try {
    const bmp = await createImageBitmap(file)
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
    if (k === 1 && file.size < 1.5 * 1048576) return file
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k)
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82))
    if (!blob || blob.size >= file.size) return file
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' })
  } catch { return file }
}

/* ============================== Page ============================== */
export default function Chat({ me, onUnreadChange }) {
  const toast = useToast()
  const access = useAccess()
  const [threads, setThreads] = useState(cache.threads)
  const [people, setPeople] = useState(cache.people || [])
  const [openId, setOpenId] = useState(() => sessionStorage.getItem('chat-open') || null)
  const [sheet, setSheet] = useState(null) // 'new' | 'group' | {info: thread}
  const [q, setQ] = useState('')
  const openRef = useRef(openId); openRef.current = openId

  const setT = useCallback((fn) => setThreads((t) => { const v = typeof fn === 'function' ? fn(t) : fn; cache.threads = v; return v }), [])

  const load = useCallback(async () => {
    const [t, p] = await Promise.all([supabase.rpc('chat_threads_list'), supabase.rpc('chat_people')])
    if (t.error) return toast(errText(t.error), 'bad')
    setT(t.data || [])
    if (p?.data) { cache.people = p.data; setPeople(p.data) }
  }, [toast, setT])
  useEffect(() => { load() }, [load])

  // Realtime: patch the list locally (no round trip); only unknown threads trigger a reload.
  useEffect(() => {
    let tm
    const reload = () => { clearTimeout(tm); tm = setTimeout(load, 300) }
    const h = (e) => {
      const { type, row, table } = e.detail
      if (table === 'chat_members') return reload()
      setT((list) => {
        if (!list) return list
        const i = list.findIndex((t) => t.id === row.thread_id)
        if (i < 0) { reload(); return list }
        const t = list[i]
        const mine = row.sender_id === me.id
        const sender = cache.people?.find((p) => p.id === row.sender_id)?.name
        const last = { kind: row.kind, body: row.body, file_name: row.file_name, deleted: !!row.deleted_at, mine, sender, at: row.created_at }
        let nt
        if (type === 'INSERT') nt = { ...t, last, last_at: row.created_at, unread: t.unread + (!mine && openRef.current !== t.id ? 1 : 0) }
        else if (t.last && t.last.at === row.created_at) nt = { ...t, last }
        else return list
        if (type !== 'INSERT' || t.is_all) { const c = [...list]; c[i] = nt; return c }
        const rest = list.filter((x) => x.id !== t.id)
        return [...rest.filter((x) => x.is_all), nt, ...rest.filter((x) => !x.is_all)]
      })
    }
    window.addEventListener('chat-msg', h)
    return () => { window.removeEventListener('chat-msg', h); clearTimeout(tm) }
  }, [load, setT, me.id])

  useEffect(() => { if (openId) sessionStorage.setItem('chat-open', openId); else sessionStorage.removeItem('chat-open') }, [openId])

  const startWith = async (uid) => {
    setSheet(null)
    const { data, error } = await supabase.rpc('chat_open_direct', { p_user: uid })
    if (error) return toast(errText(error), 'bad')
    await load()
    setOpenId(data)
  }
  const onCreated = async (id) => { setSheet(null); await load(); setOpenId(id) }
  const onRead = useCallback((id) => { setT((l) => l?.map((t) => (t.id === id && t.unread ? { ...t, unread: 0 } : t))); onUnreadChange?.() }, [setT, onUnreadChange])

  const names = useMemo(() => Object.fromEntries([[me.id, me.full_name], ...people.map((p) => [p.id, p.name])]), [people, me])
  const open = threads?.find((t) => t.id === openId)
  useEffect(() => { if (threads && openId && !open) setOpenId(null) }, [threads, openId, open])

  const list = (threads || []).filter((t) => !q || normalizeFa(t.title).includes(normalizeFa(q)))
  const others = people.filter((p) => !(threads || []).some((t) => t.other_id === p.id))
  const isAdminOf = (t) => t.kind === 'group' && !t.is_all && (t.created_by === me.id || can(access, 'users'))

  return (
    <div className={`chat ${open ? 'has-open' : ''}`}>
      <section className="chat-list">
        <div className="chat-list-head">
          <h1>گفت‌وگو</h1>
          <div className="row-gap">
            <button className="btn btn-ghost btn-sm" onClick={() => setSheet('group')}><Icon name="users" size={18} /><span>گروه جدید</span></button>
            <button className="btn btn-primary btn-sm" onClick={() => setSheet('new')}><Icon name="plus" size={18} /><span>گفت‌وگو</span></button>
          </div>
        </div>
        <SearchBox value={q} onChange={setQ} placeholder="جستجوی نام…" />
        {!threads ? <div className="page-center"><Spinner size={26} /></div> : (
          <div className="chat-threads">
            {list.map((t) => <ThreadRow key={t.id} t={t} on={t.id === openId} onOpen={setOpenId} />)}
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
          <Thread key={open.id} thread={open} me={me} names={names} onBack={() => setOpenId(null)} onRead={onRead}
            onInfo={open.kind === 'group' ? () => setSheet({ info: open }) : null} />
        ) : (
          <div className="chat-empty"><Empty icon="chat" title="یک گفت‌وگو را انتخاب کنید" text="با هر کدام از همکارانی که حساب کاربری دارند، در «گروه همه» یا در گروه‌هایی که خودتان می‌سازید، پیام، فایل و پیام صوتی بفرستید." /></div>
        )}
      </section>

      <Sheet open={sheet === 'new'} onClose={() => setSheet(null)} title="گفت‌وگوی جدید">
        <div className="form">
          <button className="chat-thread chat-new-group" onClick={() => setSheet('group')}>
            <span className="avatar av-group"><Icon name="users" size={20} /></span>
            <span className="grow"><b>ساخت گروه جدید</b><br /><small className="muted">چند نفر را با هم در یک گفت‌وگو بگذارید</small></span>
            <Icon name="chev" size={18} className="muted flip" />
          </button>
          <PeoplePicker people={people} onPick={startWith} />
        </div>
      </Sheet>
      {sheet === 'group' && <GroupForm people={people} onClose={() => setSheet(null)} onCreated={onCreated} />}
      {sheet?.info && <GroupInfo thread={sheet.info} me={me} people={people} admin={isAdminOf(sheet.info)} onClose={() => setSheet(null)}
        onChanged={load} onLeft={() => { setSheet(null); setOpenId(null); load() }} />}
    </div>
  )
}

const ThreadRow = memo(function ThreadRow({ t, on, onOpen }) {
  const group = t.kind === 'group'
  return (
    <button className={`chat-thread ${on ? 'on' : ''}`} onClick={() => onOpen(t.id)}>
      <span className={`avatar ${group ? 'av-group' : ''}`}>{t.is_all ? <Icon name="users" size={20} /> : initial(t.title)}</span>
      <span className="grow">
        <span className="chat-thread-top"><b>{t.title}</b>{t.last && <small className="muted">{dayOf(t.last.at) === tehranIso() ? hhmm(t.last.at) : jDateLong(dayOf(t.last.at)).split(' ').slice(1, 3).join(' ')}</small>}</span>
        <span className="chat-thread-bot">
          <small className="muted ellipsis">{group && t.last && !t.last.mine && !t.last.deleted && t.last.sender ? `${t.last.sender}: ` : ''}{previewOf(t.last)}</small>
          {t.unread > 0 && <span className="chat-badge">{fa(t.unread)}</span>}
        </span>
        {group ? <small className="chat-role">{t.is_all ? 'همهٔ همکاران' : `گروه · ${fa(t.members)} عضو`}</small> : t.other_role && <small className="chat-role">{t.other_role}</small>}
      </span>
    </button>
  )
})

function PeoplePicker({ people, onPick }) {
  const [q, setQ] = useState('')
  const rows = people.filter((p) => !q || normalizeFa(p.name).includes(normalizeFa(q)))
  return (
    <>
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
    </>
  )
}

/** Multi-select list of people with search. */
function PeopleChecks({ people, value, onChange }) {
  const [q, setQ] = useState('')
  const rows = people.filter((p) => !q || normalizeFa(p.name).includes(normalizeFa(q)))
  const toggle = (id) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])
  return (
    <>
      <SearchBox value={q} onChange={setQ} placeholder="جستجوی همکار…" />
      <div className="chat-threads chat-checks">
        {rows.map((p) => (
          <label key={p.id} className={`chat-thread ${value.includes(p.id) ? 'on' : ''}`}>
            <span className="avatar">{initial(p.name)}</span>
            <span className="grow"><b>{p.name}</b><br /><small className="muted">{p.role}</small></span>
            <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />
          </label>
        ))}
        {rows.length === 0 && <p className="muted center small">کسی پیدا نشد.</p>}
      </div>
    </>
  )
}

function GroupForm({ people, onClose, onCreated }) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [sel, setSel] = useState([])
  const [busy, setBusy] = useState(false)
  const create = async () => {
    if (!title.trim()) return toast('نام گروه را بنویسید', 'bad')
    if (!sel.length) return toast('دست‌کم یک نفر را انتخاب کنید', 'bad')
    setBusy(true)
    const { data, error } = await supabase.rpc('chat_create_group', { p_title: title.trim(), p_members: sel })
    setBusy(false)
    if (error) return toast(errText(error), 'bad')
    toast('گروه ساخته شد'); onCreated(data)
  }
  return (
    <Sheet open onClose={onClose} title="ساخت گروه جدید"
      footer={<Button className="btn-block" icon="check" loading={busy} onClick={create}>ساخت گروه{sel.length ? ` با ${fa(sel.length)} نفر` : ''}</Button>}>
      <div className="form">
        <Field label="نام گروه"><input className="input" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} placeholder="مثلاً سرپرست‌های تولید" autoFocus /></Field>
        <span className="field-label">اعضا</span>
        <PeopleChecks people={people} value={sel} onChange={setSel} />
      </div>
    </Sheet>
  )
}

function GroupInfo({ thread, me, people, admin, onClose, onChanged, onLeft }) {
  const toast = useToast()
  const [info, setInfo] = useState(null)
  const [title, setTitle] = useState(thread.title)
  const [adding, setAdding] = useState(null)
  const [busy, setBusy] = useState('')
  const load = useCallback(() => supabase.rpc('chat_group_info', { p_thread: thread.id }).then(({ data }) => setInfo(data)), [thread.id])
  useEffect(() => { load() }, [load])
  const call = async (key, args, msg) => {
    setBusy(key)
    const { error } = await supabase.rpc('chat_group_update', { p_thread: thread.id, ...args })
    setBusy('')
    if (error) return toast(errText(error), 'bad')
    toast(msg); setAdding(null); load(); onChanged()
  }
  const leave = async () => {
    if (!confirm('از این گروه خارج شوید؟')) return
    const { error } = await supabase.rpc('chat_leave', { p_thread: thread.id })
    if (error) return toast(errText(error), 'bad')
    toast('از گروه خارج شدید'); onLeft()
  }
  const memberIds = new Set((info?.members || []).map((m) => m.id))
  return (
    <Sheet open onClose={onClose} title={thread.is_all ? 'گروه همه' : 'اطلاعات گروه'}>
      {!info ? <Spinner /> : adding ? (
        <div className="form">
          <PeopleChecks people={people.filter((p) => !memberIds.has(p.id))} value={adding} onChange={setAdding} />
          <div className="row-gap"><Button icon="plus" loading={busy === 'add'} disabled={!adding.length} onClick={() => call('add', { p_add: adding }, 'اعضای جدید اضافه شدند')}>افزودن {adding.length ? fa(adding.length) + ' نفر' : ''}</Button><Button variant="ghost" onClick={() => setAdding(null)}>انصراف</Button></div>
        </div>
      ) : (
        <div className="form">
          {admin && (
            <Field label="نام گروه">
              <div className="row-gap"><input className="input grow" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
                {title.trim() !== thread.title && <Button loading={busy === 'title'} onClick={() => call('title', { p_title: title.trim() }, 'نام گروه عوض شد')}>ذخیره</Button>}</div>
            </Field>
          )}
          <div className="row-gap between"><span className="field-label">{fa(info.members.length)} عضو</span>{admin && <Button variant="ghost" icon="plus" onClick={() => setAdding([])}>افزودن عضو</Button>}</div>
          <div className="chat-threads">
            {info.members.map((m) => (
              <div key={m.id} className="chat-thread">
                <span className="avatar">{initial(m.name)}</span>
                <span className="grow"><b>{m.name}{m.id === me.id ? ' (شما)' : ''}</b><br /><small className="muted">{m.role}{m.id === info.created_by ? ' · سازندهٔ گروه' : ''}</small></span>
                {admin && m.id !== me.id && <button className="icon-btn sm" aria-label={`حذف ${m.name} از گروه`} onClick={() => confirm(`«${m.name}» از گروه حذف شود؟`) && call('rm' + m.id, { p_remove: [m.id] }, 'از گروه حذف شد')}><Icon name="x" size={16} /></button>}
              </div>
            ))}
          </div>
          {!thread.is_all && <Button variant="ghost-danger" icon="logout" className="btn-block" onClick={leave}>خروج از گروه</Button>}
        </div>
      )}
    </Sheet>
  )
}

/* ============================== Thread ============================== */
function Thread({ thread, me, names, onBack, onRead, onInfo }) {
  const toast = useToast()
  const [msgs, setMsgsRaw] = useState(() => cache.msgs.get(thread.id) || null)
  const [more, setMore] = useState(() => cache.more.get(thread.id) ?? false)
  const [loadingMore, setLoadingMore] = useState(false)
  const box = useRef(null)
  const inner = useRef(null)
  const stick = useRef(true)
  const keepFrom = useRef(null)
  const setMsgs = useCallback((fn) => setMsgsRaw((m) => { const v = typeof fn === 'function' ? fn(m) : fn; cache.msgs.set(thread.id, v); return v }), [thread.id])

  const markRead = useCallback(() => { supabase.rpc('chat_mark_read', { p_thread: thread.id }).then(() => onRead?.(thread.id)) }, [thread.id, onRead])
  // "seen": the latest time any other member opened this chat
  const [seenAt, setSeenAt] = useState(0)
  useEffect(() => {
    let on = true
    const bump = (rows) => { const t = Math.max(0, ...rows.filter((r) => r.user_id !== me.id && r.last_read_at).map((r) => +new Date(r.last_read_at))); setSeenAt((v) => Math.max(v, t)) }
    supabase.from('chat_members').select('user_id,last_read_at').eq('thread_id', thread.id).then(({ data }) => { if (on && data) bump(data) })
    const h = (e) => { if (e.detail.thread_id === thread.id) bump([e.detail]) }
    window.addEventListener('chat-read', h)
    return () => { on = false; window.removeEventListener('chat-read', h) }
  }, [thread.id, me.id])
  // a chat open in a hidden tab is not "seen"
  useEffect(() => {
    const v = () => document.visibilityState === 'visible' && markRead()
    document.addEventListener('visibilitychange', v)
    return () => document.removeEventListener('visibilitychange', v)
  }, [markRead])

  useEffect(() => {
    let on = true
    // fetch only what is newer than the cached copy (or the last page)
    const cached = cache.msgs.get(thread.id)
    const lastId = cached?.filter((m) => typeof m.id === 'number').at(-1)?.id
    let qy = supabase.from('chat_messages').select(COLS).eq('thread_id', thread.id)
    if (lastId) qy = qy.gt('id', lastId)
    qy.order('id', { ascending: false }).limit(PAGE).then(({ data, error }) => {
      if (!on) return
      if (error) return toast(errText(error), 'bad')
      const rows = (data || []).reverse()
      if (lastId && rows.length < PAGE) setMsgs((m) => [...(m || []), ...rows.filter((r) => !(m || []).some((x) => x.id === r.id))])
      else { setMsgs(rows); const mo = rows.length === PAGE; setMore(mo); cache.more.set(thread.id, mo) }
    })
    markRead()
    return () => { on = false }
  }, [thread.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // realtime: new + deleted messages
  useEffect(() => {
    const h = (e) => {
      const { type, row, table } = e.detail
      if (table !== 'chat_messages' || row.thread_id !== thread.id) return
      setMsgs((m) => {
        if (!m) return m
        if (type === 'INSERT') return m.some((x) => x.id === row.id) ? m : [...m, row]
        return m.map((x) => (x.id === row.id ? row : x))
      })
      if (type === 'INSERT' && row.sender_id !== me.id && document.visibilityState === 'visible') markRead()
    }
    window.addEventListener('chat-msg', h)
    return () => window.removeEventListener('chat-msg', h)
  }, [thread.id, me.id, markRead, setMsgs])

  const loadOlder = async () => {
    const first = msgs?.find((m) => typeof m.id === 'number')
    if (!first) return
    setLoadingMore(true)
    const { data } = await supabase.from('chat_messages').select(COLS).eq('thread_id', thread.id).lt('id', first.id).order('id', { ascending: false }).limit(PAGE)
    setLoadingMore(false)
    keepFrom.current = box.current.scrollHeight - box.current.scrollTop
    stick.current = false
    setMsgs((m) => [...(data || []).reverse(), ...m]); const mo = (data || []).length === PAGE; setMore(mo); cache.more.set(thread.id, mo)
  }

  useLayoutEffect(() => {
    const el = box.current
    if (!el || !msgs) return
    if (keepFrom.current != null) { el.scrollTop = el.scrollHeight - keepFrom.current; keepFrom.current = null; return }
    if (stick.current) el.scrollTop = el.scrollHeight
  }, [msgs])
  const onScroll = () => { const el = box.current; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120 }
  // Images/audio load after the first paint and make the list taller: stay pinned to the newest message.
  useEffect(() => {
    if (!inner.current || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight })
    ro.observe(inner.current); ro.observe(box.current)
    return () => ro.disconnect()
  }, [msgs === null]) // eslint-disable-line react-hooks/exhaustive-deps

  // optimistic messages: shown at once, replaced by the saved row when the server answers
  const addTemp = useCallback((row) => { stick.current = true; setMsgs((m) => [...(m || []), row]) }, [setMsgs])
  const settle = useCallback((id, row) => setMsgs((m) => {
    const without = m.filter((x) => x.id !== id)
    return row ? (without.some((x) => x.id === row.id) ? without : [...without, row]) : without
  }), [setMsgs])
  const failTemp = useCallback((id) => setMsgs((m) => m.map((x) => (x.id === id ? { ...x, failed: true, pending: false } : x))), [setMsgs])

  const del = useCallback(async (m) => {
    if (!confirm('این پیام برای همه حذف شود؟')) return
    const { error } = await supabase.rpc('chat_delete_message', { p_id: m.id })
    if (error) return toast(errText(error), 'bad')
    if (m.file_path) supabase.storage.from('chat').remove([m.file_path])
    setMsgs((x) => x.map((y) => (y.id === m.id ? { ...y, deleted_at: new Date().toISOString(), body: null } : y)))
  }, [toast, setMsgs])

  const group = thread.kind === 'group'
  let lastDay = null, lastSender = null
  return (
    <div className="thread">
      <header className="thread-head">
        <button className="icon-btn thread-back" onClick={onBack} aria-label="بازگشت به فهرست"><Icon name="chev" size={22} /></button>
        <button className="thread-title" onClick={onInfo || undefined} disabled={!onInfo}>
          <span className={`avatar ${group ? 'av-group' : ''}`}>{thread.is_all ? <Icon name="users" size={20} /> : initial(thread.title)}</span>
          <span className="grow"><b>{thread.title}</b><small className="muted">{group ? `${fa(thread.members)} عضو${onInfo ? ' · برای دیدن اعضا بزنید' : ''}` : thread.other_role}</small></span>
        </button>
        {onInfo && <button className="icon-btn" onClick={onInfo} aria-label="اطلاعات گروه"><Icon name="info" size={20} /></button>}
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
              const showName = group && !mine && (sep || lastSender !== m.sender_id)
              lastSender = m.sender_id
              return (
                <div key={m.id} className="msg-row-wrap">
                  {sep && <div className="day-sep"><span>{d === tehranIso() ? 'امروز' : jDateLong(d)}</span></div>}
                  <Bubble m={m} mine={mine} seen={mine && +new Date(m.created_at) <= seenAt} name={showName ? (names[m.sender_id] || 'کاربر حذف‌شده') : null} onDelete={del} />
                </div>
              )
            })}
          </div>
        )}
      </div>
      <Composer thread={thread} me={me} addTemp={addTemp} settle={settle} failTemp={failTemp} />
    </div>
  )
}

const DEL_MS = 2 * 60 * 1000
const Ticks = ({ seen }) => (
  <svg className={`ticks ${seen ? 'seen' : ''}`} width="17" height="11" viewBox="0 0 17 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-label={seen ? 'دیده شد' : 'ارسال شد'}>
    <path d="M1 5.8 4.4 9.2 11 1.8" />{seen && <path d="M6.4 8.4 7.2 9.2 15.8 1.8" />}
  </svg>
)
const Bubble = memo(function Bubble({ m, mine, seen, name, onDelete }) {
  const [menu, setMenu] = useState(false)
  // a message can be deleted for 2 minutes after sending
  const [, tick] = useState(0)
  const left = DEL_MS - (Date.now() - +new Date(m.created_at))
  const canDel = typeof m.id === 'number' && left > 0
  useEffect(() => {
    if (!mine || !canDel) return
    const t = setTimeout(() => { setMenu(false); tick((x) => x + 1) }, left + 100)
    return () => clearTimeout(t)
  }, [mine, canDel, left > 0]) // eslint-disable-line react-hooks/exhaustive-deps
  const sticker = stickerOf(m.body)
  const deleted = !!m.deleted_at
  const real = typeof m.id === 'number'
  return (
    <div className={`msg ${mine ? 'mine' : ''} ${deleted ? 'deleted' : ''} ${m.pending ? 'pending' : ''} ${m.failed ? 'failed' : ''}`}
      onContextMenu={(e) => { if (mine && !deleted && real && canDel) { e.preventDefault(); setMenu(true) } }}>
      <div className={`msg-bubble ${sticker ? 'msg-sticker' : ''}`}>
        {name && <b className="msg-name">{name}</b>}
        {deleted ? <span className="muted"><Icon name="trash" size={14} /> این پیام حذف شد</span> : (
          <>
            {m.kind === 'image' && <ImageMsg m={m} />}
            {m.kind === 'voice' && <VoiceMsg m={m} />}
            {m.kind === 'file' && <FileMsg m={m} />}
            {sticker ? <span className="sticker" aria-label="استیکر">{sticker}</span> : m.body && <p className="msg-text">{m.body}</p>}
          </>
        )}
        <span className="msg-meta">{m.failed ? 'ارسال نشد' : m.pending ? <><Icon name="clock" size={11} /> در حال ارسال</> : <>{hhmm(m.created_at)}{mine && !deleted && <Ticks seen={seen} />}</>}</span>
      </div>
      {mine && !deleted && real && canDel && (
        <div className="msg-actions">
          {menu ? (
            <><button className="btn btn-danger btn-xs" onClick={() => { setMenu(false); onDelete(m) }}>حذف</button><button className="btn btn-ghost btn-xs" onClick={() => setMenu(false)}>نه</button></>
          ) : <button className="icon-btn sm" onClick={() => setMenu(true)} aria-label="حذف پیام"><Icon name="trash" size={15} /></button>}
        </div>
      )}
    </div>
  )
})

function ImageMsg({ m }) {
  const remote = useSigned(m.local ? null : m.file_path)
  const url = m.local || remote
  return url ? <a href={url} target="_blank" rel="noopener noreferrer" className="msg-img"><img src={url} alt={m.file_name || 'تصویر'} loading="lazy" decoding="async" /></a> : <div className="msg-img ph"><Spinner /></div>
}
function VoiceMsg({ m }) {
  const remote = useSigned(m.local ? null : m.file_path)
  const url = m.local || remote
  return (
    <div className="msg-voice">
      <Icon name="mic" size={18} />
      {url ? <audio controls preload="none" src={url} /> : <Spinner />}
      {m.duration_s != null && <small className="muted">{mmss(m.duration_s)}</small>}
    </div>
  )
}
function FileMsg({ m }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const get = async () => {
    if (m.pending) return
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
      <span className="msg-file-ic">{busy || m.pending ? <Spinner /> : <Icon name="download" size={18} />}</span>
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
let tempSeq = 0
const tempId = () => `tmp-${Date.now()}-${tempSeq++}`

function Composer({ thread, me, addTemp, settle, failTemp }) {
  const toast = useToast()
  const [text, setText] = useState('')
  const [rec, setRec] = useState(null)
  const [sec, setSec] = useState(0)
  const fileRef = useRef(null)
  const ta = useRef(null)

  useEffect(() => {
    if (!rec) return
    const t = setInterval(() => setSec((Date.now() - rec.start) / 1000), 250)
    return () => clearInterval(t)
  }, [rec])
  useEffect(() => () => rec?.stream.getTracks().forEach((t) => t.stop()), [rec])
  useLayoutEffect(() => { const el = ta.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 140) + 'px' } }, [text])

  const base = () => ({ thread_id: thread.id, sender_id: me.id, created_at: new Date().toISOString(), pending: true })
  const send = async (args) => {
    const { data, error } = await supabase.rpc('chat_send', { p_thread: thread.id, ...args })
    if (error) throw error
    return data
  }

  const [stk, setStk] = useState(false)
  useEffect(() => {
    if (!stk) return
    const k = (e) => e.key === 'Escape' && setStk(false)
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [stk])
  const sendSticker = (em) => {
    setStk(false)
    const id = tempId(), body = `[[st:${em}]]`
    addTemp({ ...base(), id, kind: 'text', body })
    send({ p_kind: 'text', p_body: body }).then((row) => settle(id, row)).catch((e) => { failTemp(id); toast(errText(e), 'bad') })
  }

  const sendText = () => {
    const body = text.trim()
    if (!body) return
    setText('')
    ta.current?.focus()
    const id = tempId()
    addTemp({ ...base(), id, kind: 'text', body })
    send({ p_kind: 'text', p_body: body }).then((row) => settle(id, row)).catch((e) => { failTemp(id); toast(errText(e), 'bad') })
  }

  // Upload in the background; the message shows immediately (with a local preview for images/voice).
  const upload = async (blob, name, kind, extra = {}) => {
    const mime = blob.type || 'application/octet-stream'
    const id = tempId()
    const local = kind === 'image' || kind === 'voice' ? URL.createObjectURL(blob) : null
    addTemp({ ...base(), id, kind, file_name: name, file_size: blob.size, mime, local, duration_s: extra.p_duration ?? null, body: extra.p_body || null })
    try {
      const path = `${thread.id}/${crypto.randomUUID()}.${extOf(name, mime)}`
      const { error } = await supabase.storage.from('chat').upload(path, blob, { contentType: mime, upsert: false, cacheControl: '31536000' })
      if (error) throw error
      const row = await send({ p_kind: kind, p_file_path: path, p_file_name: name, p_file_size: blob.size, p_mime: mime, ...extra })
      if (local) urlCache.set(path, { url: local, exp: Date.now() + 3500e3 }) // reuse the local copy, no re-download
      settle(id, row)
    } catch (e) { failTemp(id); toast(errText(e), 'bad') }
  }

  const onFiles = async (files) => {
    if (!files.length) return
    const caption = text.trim()
    if (caption) setText('')
    let i = 0
    for (const f0 of files) {
      i++
      if (f0.size > MAX_MB * 1048576) { toast(`«${f0.name}» بزرگ‌تر از ${fa(MAX_MB)} مگابایت است`, 'bad'); continue }
      const isImg = f0.type.startsWith('image/')
      const f = isImg ? await shrinkImage(f0) : f0
      upload(f, f0.name, isImg ? 'image' : 'file', i === files.length && caption ? { p_body: caption } : {})
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  const startRec = async () => {
    const mime = pickMime()
    if (mime === null || !navigator.mediaDevices?.getUserMedia) return toast('ضبط صدا در این مرورگر پشتیبانی نمی‌شود', 'bad')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 24000 } : undefined)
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
    r.mr.onstop = () => {
      r.stream.getTracks().forEach((t) => t.stop())
      if (!keep) return
      if (dur < 0.8) return toast('پیام صوتی خیلی کوتاه بود', 'bad')
      const type = r.mr.mimeType || r.chunks[0]?.type || 'audio/webm'
      upload(new Blob(r.chunks, { type }), `voice-${Date.now()}.${extOf('', type)}`, 'voice', { p_duration: Math.round(dur * 10) / 10 })
    }
    r.mr.stop()
    setRec(null)
  }

  // desktop: Enter sends the recording
  const stopRef = useRef(null)
  stopRef.current = stopRec
  useEffect(() => {
    if (!rec) return
    const k = (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !window.matchMedia('(min-width: 900px)').matches) return
      e.preventDefault(); stopRef.current(true)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [rec])

  if (rec) {
    return (
      <div className="composer recording">
        <button className="icon-btn" onClick={() => stopRec(false)} aria-label="لغو ضبط"><Icon name="trash" size={20} /></button>
        <span className="rec-dot" /><b className="mono grow">{mmss(sec)}</b><span className="muted small">در حال ضبط…<span className="rec-hint"> (Enter برای ارسال)</span></span>
        <button className="send-btn" onClick={() => stopRec(true)} aria-label="ارسال پیام صوتی"><Icon name="send" size={20} /></button>
      </div>
    )
  }
  return (
    <div className="composer">
      {stk && (
        <div className="sticker-panel" role="dialog" aria-label="استیکرها">
          {STICKERS.map((em) => <button key={em} className="sticker-pick" onClick={() => sendSticker(em)} aria-label={`استیکر ${em}`}>{em}</button>)}
        </div>
      )}
      <button className={`icon-btn ${stk ? 'on' : ''}`} onClick={() => setStk((v) => !v)} aria-label="استیکرها" aria-expanded={stk}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 12a8 8 0 1 0-8 8h1.5c3.6 0 6.5-2.9 6.5-6.5z" /><path d="M20 13.5c-3.5.2-6.5-2.5-6.5-6" /><circle cx="9" cy="10" r=".7" fill="currentColor" /><path d="M8.5 14c.8 1.2 2.2 1.8 3.5 1.6" /></svg>
      </button>
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => onFiles([...e.target.files])} />
      <button className="icon-btn" onClick={() => fileRef.current?.click()} aria-label="پیوست فایل"><Icon name="clip" size={21} /></button>
      <textarea ref={ta} className="input composer-input" rows={1} dir="auto" placeholder="پیام…" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(min-width: 900px)').matches) { e.preventDefault(); sendText() } }} />
      {text.trim() ? (
        <button className="send-btn" onClick={sendText} aria-label="ارسال"><Icon name="send" size={20} /></button>
      ) : (
        <button className="send-btn mic" onClick={startRec} aria-label="ضبط پیام صوتی"><Icon name="mic" size={20} /></button>
      )}
    </div>
  )
}
