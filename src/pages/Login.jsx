import { useState } from 'react'
import { supabase, usernameToEmail, errText, normPw } from '../lib/supabase'
import { Icon, Spinner, Credit } from '../components/ui'
import { LogoMark, LogoWord } from '../components/Logo'

export default function Login() {
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const [show, setShow] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setErr('')
    if (!u.trim() || !p) return setErr('نام کاربری و رمز عبور را وارد کنید')
    setBusy(true)
    const { error } = await supabase.auth.signInWithPassword({ email: usernameToEmail(u), password: normPw(p) })
    setBusy(false)
    if (error) setErr(errText(error))
  }

  return (
    <div className="login">
      <div className="login-bg" aria-hidden="true">
        <span className="blob b1" /><span className="blob b2" /><span className="blob b3" />
      </div>
      <form className="login-card" onSubmit={submit}>
        <div className="login-logo"><LogoMark size={88} tile /><LogoWord height={24} /></div>
        <h1>سیستم جامع نرم‌افزاری آویتا</h1>

        <label className="field">
          <span className="field-label">نام کاربری</span>
          <div className="input-ic">
            <Icon name="user" size={18} />
            <input className="input" dir="ltr" autoCapitalize="none" autoCorrect="off" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} />
          </div>
        </label>
        <label className="field">
          <span className="field-label">رمز عبور</span>
          <div className="input-ic">
            <Icon name="key" size={18} />
            <input className="input" dir="ltr" type={show ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} />
            <button type="button" className="icon-btn eye" onClick={() => setShow(!show)} aria-label={show ? 'پنهان کردن رمز' : 'نمایش رمز'}><Icon name="eye" size={18} /></button>
          </div>
        </label>
        {err && <div className="form-err"><Icon name="alert" size={16} /> {err}</div>}
        <button className="btn btn-primary btn-block btn-lg" disabled={busy}>
          {busy ? <Spinner /> : <Icon name="login" size={18} />}<span>ورود</span>
        </button>
      </form>
      <Credit className="credit-login" />
    </div>
  )
}
