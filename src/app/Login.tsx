import { useState, type FormEvent } from 'react'
import { ArrowRight, CheckCircle2, Command, LockKeyhole, Moon, ShieldCheck, Sun, Workflow, Users, Waypoints } from 'lucide-react'
import { authenticate, type AuthAccount } from '../auth/auth'

export default function Login({ onLogin }: { onLogin: (account: AuthAccount) => void }) {
  const [username,setUsername]=useState('')
  const [password,setPassword]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [theme,setTheme]=useState<'light'|'dark'>(()=>(localStorage.getItem('projectflow-theme') as 'light'|'dark')||'light')
  const submit=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();setError('');setBusy(true)
    try{onLogin(await authenticate(username,password))}
    catch(e){setError(e instanceof Error?e.message:'Unable to sign in.')}
    finally{setBusy(false)}
  }
  return <main className={`login-shell login-redesign app-shell theme-${theme}`}>
    <section className="login-story">
      <div className="login-brand"><span className="login-brand-mark"><Command size={20}/></span><span>projectflow<span className="login-brand-dot">.</span></span></div>
      <div className="login-story-content">
        <span className="login-overline"><i/> THE DELIVERY COMMAND CENTRE</span>
        <h1>Make delivery<br/><em>move forward.</em></h1>
        <p>Bring projects, people, plans and decisions into one connected delivery workspace.</p>
        <div className="login-feature-stack">
          <div><span className="login-feature-icon feature-violet"><Waypoints size={18}/></span><span><strong>One connected view</strong><small>Keep every workstream aligned to the project outcome.</small></span><CheckCircle2 className="login-feature-check" size={17}/></div>
          <div><span className="login-feature-icon feature-coral"><Users size={18}/></span><span><strong>Clear ownership</strong><small>Make responsibilities and decisions visible.</small></span><CheckCircle2 className="login-feature-check" size={17}/></div>
          <div><span className="login-feature-icon feature-sage"><Workflow size={18}/></span><span><strong>Delivery intelligence</strong><small>See progress, risks and governance together.</small></span><CheckCircle2 className="login-feature-check" size={17}/></div>
        </div>
      </div>
      <div className="login-story-footer"><span>PLAN <b>·</b> DELIVER <b>·</b> GOVERN</span><span>PROJECTFLOW / WORKSPACE</span></div>
      <div className="login-orbit login-orbit-one"/><div className="login-orbit login-orbit-two"/>
      <div className="login-story-index">PF <span>/</span> 001</div>
    </section>
    <section className="login-panel">
      <div className="login-panel-top"><span>WORKSPACE ACCESS</span><button className="login-theme-toggle" type="button" onClick={()=>setTheme(value=>value==='dark'?'light':'dark')} aria-label="Switch theme" title="Switch theme">{theme==='dark'?<Sun size={17}/>:<Moon size={17}/>}</button></div>
      <div className="login-card">
        <div className="login-card-heading"><span className="login-card-mark"><Command size={20}/></span><span className="login-card-kicker">WELCOME BACK</span></div>
        <h2>Sign in to ProjectFlow</h2>
        <p className="login-card-intro">Your delivery workspace is ready when you are.</p>
        <form onSubmit={submit} className="login-form">
          <label className="login-field"><span>Username</span><input autoComplete="username" autoFocus value={username} onChange={e=>setUsername(e.target.value)} placeholder="Enter your username" required/></label>
          <label className="login-field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="Enter your password" required/></label>
          {error&&<p className="login-error" role="alert">{error}</p>}
          <button className="login-submit" type="submit" disabled={busy}>{busy?'Signing in…':'Sign in'}{!busy&&<ArrowRight size={17}/>}</button>
        </form>
        <div className="login-security-note"><LockKeyhole size={15}/><span>Authorised workspace users only</span></div>
      </div>
      <div className="login-panel-footer"><ShieldCheck size={14}/><span>Secure workspace access <i/> Local-first · This device</span></div>
    </section>
  </main>
}
