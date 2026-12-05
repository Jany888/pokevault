import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { ArrowLeft, LogIn } from 'lucide-react'
import toast from 'react-hot-toast'
import AuthStartupScreen from '../components/AuthStartupScreen'
import { login } from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'

export default function Login() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const { user, loading: authLoading, connectionError, loginUser, retryConnection, setupRequired } = useAuth()
  const { t } = useSettings()
  const navigate = useNavigate()

  if (authLoading) {
    return <AuthStartupScreen connectionError={connectionError} onRetry={retryConnection} />
  }

  if (user) {
    return <Navigate to="/" replace />
  }

  if (setupRequired) return <Navigate to="/setup" replace />

  const handleSubmit = async (e) => {
    e.preventDefault()
    setLoading(true)

    try {
      const data = await login(username, password)
      loginUser(data.access_token, data.user)
      navigate('/')
    } catch (err) {
      toast.error(err.response?.data?.detail || t('auth.loginFailed'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-bg-primary">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(255,255,255,0.08),_transparent_32%),radial-gradient(circle_at_bottom_right,_rgba(227,0,11,0.18),_transparent_28%)]" />
      <div className="absolute inset-0 backdrop-blur-[2px]" />

      <div className="relative flex min-h-screen items-center justify-center p-4 sm:p-6">
        <div
          className="w-full max-w-md rounded-[2rem] border border-border bg-bg-card p-6 shadow-2xl backdrop-blur-xl sm:p-8"
          style={{ backgroundColor: 'rgba(26, 26, 46, 0.78)' }}
        >
          <div className="mb-8 text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.35em] text-text-muted">PokeVault</p>
            <h1 className="mt-4 text-3xl font-semibold text-text-primary">
              {t('auth.login')}
            </h1>
            <p className="mt-2 text-sm text-text-muted">{t('auth.signInToCollection')}</p>
          </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="admin-username" className="mb-1 block text-xs text-text-secondary">{t('auth.username')}</label>
                <input
                  id="admin-username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="input w-full"
                  autoFocus
                  required
                />
              </div>

              <div>
                <label htmlFor="admin-password" className="mb-1 block text-xs text-text-secondary">{t('auth.password')}</label>
                <input
                  id="admin-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="input w-full"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={loading || !username || !password}
                className="btn-primary w-full"
              >
                <LogIn size={16} /> {loading ? t('auth.signingIn') : t('auth.login')}
              </button>
              <button type="button" className="btn-ghost w-full" onClick={() => navigate('/')}>
                <ArrowLeft size={16} /> Home
              </button>
            </form>
        </div>
      </div>
    </div>
  )
}
