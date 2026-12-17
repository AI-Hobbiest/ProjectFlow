import { useState, type FormEvent } from 'react'
import { ArrowRight, Command, Moon, ShieldCheck, Sun, Workflow } from 'lucide-react'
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
  return <main className={`login-shell app-shell theme-${theme}`}>
    <section className="login-story">
      <div className="login-brand"><span className="login-brand-mark"><Command size={20}/></span><span>projectflow<span className="login-brand-dot">.</span></span></div>
      <div className="login-story-content">
        <span className="login-overline">THE DELIVERY COMMAND CENTRE</span>
        <h1>Make delivery<br/><em>move forward.</em></h1>
        <p>One connected workspace for projects, people, plans, risks and decisions.</p>
        <div className="login-feature-stack">
          <div><span className="login-feature-icon feature-violet"><Workflow size={17}/></span><span><strong>Connected delivery</strong><small>One project record. Every workstream in sync.</small></span></div>
          <div><span className="login-feature-icon feature-coral"><ShieldCheck size={17}/></span><span><strong>Clear accountability</strong><small>Roles, ownership and decisions in view.</small></span></div>
        </div>
      </div>
      <div className="login-story-footer"><span>PROJECTFLOW WORKSPACE</span><span>PLAN · DELIVER · GOVERN</span></div>
      <div className="login-orbit login-orbit-one"/><div className="login-orbit login-orbit-two"/>
    </section>
    <section className="login-panel">
      <div className="login-panel-top"><span>WORKSPACE ACCESS</span><button className="login-theme-toggle" type="button" onClick={()=>setTheme(value=>value==='dark'?'light':'dark')} aria-label="Switch theme">{theme==='dark'?<Sun size={17}/>:<Moon size={17}/>}</button></div>
      <div className="login-card">
        <div className="login-card-mark"><Command size={20}/></div>
        <span className="login-card-kicker">WELCOME BACK</span>
        <h2>Sign in to ProjectFlow</h2>
        <p>Use your workspace credentials to continue.</p>
        <form onSubmit={submit} className="login-form">
          <label className="login-field"><span>Username</span><input autoComplete="username" autoFocus value={username} onChange={e=>setUsername(e.target.value)} placeholder="Enter your username" required/></label>
          <label className="login-field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="Enter your password" required/></label>
          {error&&<p className="login-error" role="alert">{error}</p>}
          <button className="login-submit" type="submit" disabled={busy}>{busy?'Signing in…':'Sign in'}{!busy&&<ArrowRight size={17}/>}</button>
        </form>
        <div className="login-security-note"><ShieldCheck size={15}/><span>Authorised workspace users only</span></div>
      </div>
      <div className="login-panel-footer">MVP workspace access · Account directory hosted with this website.</div>
    </section>
  </main>
}
