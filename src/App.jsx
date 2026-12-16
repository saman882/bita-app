import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { supabase, errText } from './lib/supabase'
import { syncServerClock } from './lib/clock'
import { AccessCtx, useAccess, can } from './lib/access'
import { Icon, Spinner, ToastProvider, Button, Credit, useToast } from './components/ui'
import Login from './pages/Login'
import Account from './pages/Account'
import { previewOf } from './lib/chatFmt'
import { Logo, LogoMark } from './components/Logo'

const Reports = lazy(() => import('./pages/Reports'))
const Dashboard = lazy(() => import('./pages/Reports').then((m) => ({ default: m.Dashboard })))
// Every section is its own small file, downloaded only when opened (and pre-fetched in idle time).
const loadEntry = () => import('./pages/Entry')
const loadChat = () => import('./pages/Chat')
const Entry = lazy(loadEntry)
const Chat = lazy(loadChat)
const BaseInfo = lazy(() => import('./pages/BaseInfo'))
const Purge = lazy(() => import('./pages/Purge'))
const Backup = lazy(() => import('./pages/Backup'))
const Users = lazy(() => import('./pages/People').then((m) => ({ default: m.Users })))
const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 1500))

/** Tabs in display order; each is shown only with one of the listed permissions. */
const ALL_TABS = [
  { id: 'dashboard', label: 'داشبورد', short: 'خانه', icon: 'home', perms: ['reports_staff', 'reports_production', 'reports_sales'] },
  { id: 'reports', label: 'گزارش‌ها', icon: 'chart', perms: ['reports_staff', 'reports_production', 'reports_sales'] },
  { id: 'entry', label: 'ثبت روزانه', short: 'ثبت', icon: 'cal', perms: ['entry_production', 'entry_sales'] },
  { id: 'chat', label: 'گفت‌وگو', icon: 'chat' },
  { id: 'base', label: 'اطلاعات پایه', short: 'اطلاعات', icon: 'box' },
  { id: 'users', label: 'حساب‌های کاربری', short: 'حساب‌ها', icon: 'key', perms: ['users'], desktopOnly: true },
  { id: 'backup', label: 'پشتیبان‌گیری', icon: 'download', perms: ['data_purge'], desktopOnly: true },
  { id: 'purge', label: 'پاک‌سازی داده‌ها', icon: 'trash', perms: ['data_purge'], desktopOnly: true },
  { id: 'account', label: 'حساب من', short: 'من', icon: 'user' },
]

export default function App() {
  return (
    <ToastProvider>
      <Root />
    </ToastProvider>
  )
}

function Root() {
  const [session, setSession] = useState(undefined)
  const [profile, setProfile] = useState(null)
  const [access, setAccess] = useState(null)
  const [profileErr, setProfileErr] = useState('')

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  const uid = session?.user?.id
  const loadProfile = useCallback(async () => {
    if (!uid) { setProfile(null); setAccess(null); return }
    setProfileErr('')
    syncServerClock()
    const [p, a] = await Promise.all([supabase.from('profiles').select('*').eq('id', uid).maybeSingle(), supabase.rpc('my_access')])
    if (p.error || a.error) return setProfileErr(errText(p.error || a.error))
    if (!p.data) return setProfileErr('این حساب دیگر دسترسی ندارد. با مدیر تماس بگیرید.')
    if (!p.data.active || !a.data) return setProfileErr('حساب شما غیرفعال شده است. با مدیر تماس بگیرید.')
    setProfile(p.data)
    setAccess(a.data)
  }, [uid])
  useEffect(() => { loadProfile() }, [loadProfile])
  useEffect(() => { if (uid) checkVersion() }, [uid])

  if (session === undefined) return <Splash />
  if (!session) return <Login />
  if (profileErr) return (
    <div className="page-center full">
      <p>{profileErr}</p>
      <Button variant="ghost" icon="logout" onClick={() => supabase.auth.signOut()}>خروج</Button>
    </div>
  )
  if (!profile || !access) return <Splash />
  return (
    <AccessCtx.Provider value={access}>
      <Shell profile={profile} reloadProfile={loadProfile} />
    </AccessCtx.Provider>
  )
}

// The database records the latest released build. A device still running an older cached copy
// drops its offline cache and reloads once, so it never stays on old code.
async function checkVersion() {
  if (__BUILD__ === 'dev') return
  const { data } = await supabase.from('app_settings').select('value').eq('key', 'app_version').maybeSingle()
  const latest = data?.value?.build
  if (!latest || latest === __BUILD__) return
  const tried = sessionStorage.getItem('bita-ver')
  if (tried === latest) return
  sessionStorage.setItem('bita-ver', latest)
  try { for (const r of (await navigator.serviceWorker?.getRegistrations()) || []) await r.unregister() } catch (e) { /* ignore */ }
  try { for (const k of await caches.keys()) await caches.delete(k) } catch (e) { /* ignore */ }
  location.reload()
}

const Splash = () => (
  <div className="page-center full"><LogoMark className="pulse-soft" size={64} tile /><Spinner /></div>
)

function Shell({ profile, reloadProfile }) {
  const access = useAccess()
  const tabs = ALL_TABS.filter((t) => !t.perms || can(access, ...t.perms))
  const [tab, setTab] = useState(() => {
    const h = location.hash.slice(1)
    return tabs.some((t) => t.id === h) ? h : tabs[0].id
  })
  const [workers, setWorkers] = useState([])
  const [navKey, setNavKey] = useState(0)
  const [reportTab, setReportTab] = useState(null)

  // Chat: unread badge + realtime events (broadcast to the chat page as window events)
  const [unread, setUnread] = useState(0)
  const toast = useToast()
  const tabRef = useRef(tab); tabRef.current = tab
  const unreadTimer = useRef(null)
  const refreshUnread = useCallback(() => {
    clearTimeout(unreadTimer.current)
    unreadTimer.current = setTimeout(async () => {
      const { data } = await supabase.rpc('chat_unread_total')
      if (typeof data === 'number') setUnread(data)
    }, 200)
  }, [])
  useEffect(() => {
    refreshUnread()
    const ch = supabase.channel('chat-rt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages' }, (p) => {
        const row = p.new
        if (!row?.id) return
        window.dispatchEvent(new CustomEvent('chat-msg', { detail: { type: p.eventType, row, table: 'chat_messages' } }))
        if (p.eventType === 'INSERT' && row.sender_id !== profile.id) {
          const open = tabRef.current === 'chat' && sessionStorage.getItem('chat-open') === row.thread_id && document.visibilityState === 'visible'
          if (!open) setUnread((n) => n + 1) // counted locally, no server round trip
          if (tabRef.current !== 'chat') toast(`پیام تازه: ${previewOf({ kind: row.kind, body: row.body, file_name: row.file_name })}`.slice(0, 90), 'info')
        }
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_members', filter: `user_id=eq.${profile.id}` }, (p) => {
        window.dispatchEvent(new CustomEvent('chat-msg', { detail: { type: 'INSERT', row: p.new, table: 'chat_members' } }))
        refreshUnread()
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_members' }, (p) => {
        if (p.new?.thread_id) window.dispatchEvent(new CustomEvent('chat-read', { detail: p.new }))
      })
      .subscribe()
    idle(() => { loadChat(); loadEntry() })
    const vis = () => document.visibilityState === 'visible' && refreshUnread()
    document.addEventListener('visibilitychange', vis)
    return () => { supabase.removeChannel(ch); document.removeEventListener('visibilitychange', vis) }
  }, [profile.id, refreshUnread, toast])
  useEffect(() => { document.title = (unread > 0 ? `(${unread.toLocaleString('fa-IR')}) ` : '') + 'سیستم جامع نرم‌افزاری آویتا' }, [unread])

  const loadWorkers = useCallback(async () => {
    const { data } = await supabase.from('workers').select('*').order('full_name')
    setWorkers(data || [])
  }, [])
  useEffect(() => { loadWorkers() }, [loadWorkers])

  const go = (id, sub = null) => {
    setReportTab(sub)
    setTab(id)
    setNavKey((k) => k + 1) // re-open a section from its start (e.g. back to the base-info hub)
    history.replaceState(null, '', '#' + id)
    window.scrollTo({ top: 0 })
    if (id === 'base' || id === 'reports') loadWorkers()
  }

  return (
    <div className="shell">
      <aside className="side">
        <Logo className="side-logo" />
        <nav>
          {tabs.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => go(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
              <Icon name={t.icon} /><span>{t.label}</span>{t.id === 'chat' && unread > 0 && <span className="nav-badge">{unread > 99 ? '۹۹+' : unread.toLocaleString('fa-IR')}</span>}
            </button>
          ))}
        </nav>
        <div className="side-user"><div className="avatar">{profile.full_name.trim()[0]}</div><div><b>{profile.full_name}</b><small className="muted">{access.role}</small></div></div>
        <Credit />
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="brand"><LogoMark size={34} tile /><b>آویتا</b><span className="role-chip">{access.role}</span></div>
          <button className="avatar sm" aria-label="حساب من" onClick={() => go('account')}>{profile.full_name.trim()[0]}</button>
        </header>
        <div key={`${tab}-${navKey}`} className="view">
          <Suspense fallback={<div className="page-center"><Spinner size={28} /></div>}>
          {tab === 'dashboard' && <Dashboard onOpen={(t) => go('reports', t)} />}
          {tab === 'reports' && <Reports workers={workers} initialTab={reportTab} />}
          {tab === 'entry' && <Entry />}
          {tab === 'chat' && <Chat me={profile} onUnreadChange={refreshUnread} />}
          {tab === 'base' && <BaseInfo workers={workers} reloadWorkers={loadWorkers} me={profile} />}
          {tab === 'users' && can(access, 'users') && <Users me={profile} onMeChanged={reloadProfile} />}
          {tab === 'backup' && can(access, 'data_purge') && <Backup />}
          {tab === 'purge' && can(access, 'data_purge') && <Purge />}
          {tab === 'account' && <Account profile={profile} onChanged={reloadProfile} onPurge={() => go('purge')} onBackup={() => go('backup')} onUsers={() => go('users')} />}
          </Suspense>
        </div>
      </main>

      <nav className="bottom-nav">
        {tabs.filter((t) => !t.desktopOnly).map((t) => (
          <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => go(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
            <span className="nav-ic"><Icon name={t.icon} size={22} />{t.id === 'chat' && unread > 0 && <span className="nav-badge">{unread > 99 ? '۹۹+' : unread.toLocaleString('fa-IR')}</span>}</span><span>{t.short || t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}
