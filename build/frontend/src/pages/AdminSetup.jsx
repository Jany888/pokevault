import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ShieldCheck } from 'lucide-react'
import { getApiErrorMessage, getAuthMode, setupAdministrator } from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import AuthStartupScreen from '../components/AuthStartupScreen'

function SetupForm({ initialUsername }) {
  const [username, setUsername] = useState(initialUsername.slice(0, 32))
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const { loginUser, retryConnection } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const matches = password === confirmation
  const tooLong = new TextEncoder().encode(password).length > 72
  const canSubmit = username.trim().length >= 2 && [...password].length >= 12 && !tooLong && matches && !pending

  const submit = async event => {
    event.preventDefault()
    if (!canSubmit) return
    setPending(true)
    setError('')
    try {
      const result = await setupAdministrator({ username: username.trim(), password, confirm_password: confirmation })
      setPassword('')
      setConfirmation('')
      queryClient.clear()
      loginUser(result.access_token, result.user)
      navigate('/', { replace: true })
    } catch (failure) {
      setError(getApiErrorMessage(failure, 'Could not create the administrator. Try again.'))
      if (failure.response?.status === 409) {
        const mode = await getAuthMode().catch(() => null)
        if (mode?.setup_required === false) retryConnection()
      }
    } finally {
      setPending(false)
    }
  }

  return <main className="flex min-h-dvh items-center justify-center bg-bg-primary px-4 py-8 sm:px-6">
    <section className="w-full max-w-md rounded-3xl border border-border bg-bg-card p-6 shadow-xl sm:p-8">
      <div className="mb-6 text-center">
        <ShieldCheck size={40} className="mx-auto text-brand-red" aria-hidden="true" />
        <p className="mt-4 text-xs font-semibold uppercase tracking-[0.25em] text-text-muted">PokeVault</p>
        <h1 className="mt-3 text-2xl font-bold text-text-primary">Set up your administrator</h1>
        <p className="mt-2 text-sm text-text-secondary">Welcome! Choose your administrator login to get started.</p>
      </div>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="setup-username" className="mb-1 block text-xs text-text-secondary">Username</label>
          <input id="setup-username" type="text" autoComplete="username" autoCapitalize="none" value={username}
            minLength={2} maxLength={32} required disabled={pending} autoFocus onChange={event => setUsername(event.target.value)} className="input w-full" />
        </div>
        <div>
          <label htmlFor="setup-password" className="mb-1 block text-xs text-text-secondary">Admin password</label>
          <input id="setup-password" type="password" autoComplete="new-password" value={password} minLength={12} maxLength={72}
            required disabled={pending} onChange={event => setPassword(event.target.value)} className="input w-full" aria-describedby="setup-password-help" />
          <p id="setup-password-help" className="mt-2 text-xs text-text-muted">Use at least 12 characters. You can use a long passphrase.</p>
        </div>
        <div>
          <label htmlFor="setup-confirmation" className="mb-1 block text-xs text-text-secondary">Confirm password</label>
          <input id="setup-confirmation" type="password" autoComplete="new-password" value={confirmation} minLength={12} maxLength={72}
            required disabled={pending} onChange={event => setConfirmation(event.target.value)} className="input w-full" />
        </div>
        {confirmation && !matches && <p className="text-sm text-brand-red" role="status">Passwords do not match.</p>}
        {tooLong && <p className="text-sm text-brand-red" role="status">Password is too long. Use fewer characters.</p>}
        {error && <p className="break-words text-sm text-brand-red" role="alert">{error}</p>}
        <button type="submit" className="btn-primary w-full" disabled={!canSubmit}>
          <ShieldCheck size={16} aria-hidden="true" /> {pending ? 'Creating administrator…' : 'Create administrator'}
        </button>
      </form>
    </section>
  </main>
}

export default function AdminSetup() {
  const { user, loading, connectionError, retryConnection, setupRequired, setupUsername } = useAuth()
  if (loading) return <AuthStartupScreen connectionError={connectionError} onRetry={retryConnection} />
  if (user) return <Navigate to="/" replace />
  if (!setupRequired) return <Navigate to="/login" replace />
  return <SetupForm initialUsername={setupUsername || 'admin'} />
}
