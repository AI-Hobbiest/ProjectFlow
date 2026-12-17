import { useState, type FormEvent } from 'react'
import { authenticate, type AuthAccount } from '../auth/auth'
export default function Login({ onLogin }: { onLogin: (account: AuthAccount) => void }) {
  const [username,setUsername]=useState('')
  const [password,setPassword]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const submit=async(event:FormEvent)=>{event.preventDefault();setError('');setBusy(true);try{onLogin(await authenticate(username,password))}catch(e){setError(e instanceof Error?e.message:'Unable to sign in.')}finally{setBusy(false)}}
  return <main className="app-shell theme-light" style={{minHeight:'100vh',display:'grid',placeItems:'center',padding:24}}>
    <section className="studio-panel" style={{width:'min(440px,100%)',padding:32}}>
      <div className="brand-name" style={{fontSize:26,marginBottom:8}}>projectflow<span>.</span></div>
      <span className="panel-kicker">WORKSPACE SIGN IN</span><h1 style={{margin:'12px 0'}}>Welcome back</h1>
      <p className="page-subtitle">Sign in with your ProjectFlow account.</p>
      <form onSubmit={submit} style={{display:'grid',gap:16,marginTop:24}}>
        <label className="field"><span>Username</span><input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required/></label>
        <label className="field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>
        {error&&<p className="inline-error" role="alert">{error}</p>}
        <button className="primary-button" type="submit" disabled={busy}>{busy?'Signing in…':'Sign in'}</button>
      </form>
      <p className="page-subtitle" style={{marginTop:20,fontSize:12}}>MVP authentication · account directory hosted with this website.</p>
    </section>
  </main>
}
