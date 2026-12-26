import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Sparkles } from 'lucide-react'
import { api, safeNext } from '../api'
import { BASE_PATH } from '../base'
import { startSession } from '../lib/accountState'

export default function LoginPage() {
  const [mode, setMode] = useState<'loading' | 'login' | 'setup' | 'signup'>('loading')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [setupCode, setSetupCode] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  // Only a router in front of per-account backends offers sign-up.
  const [signupOpen, setSignupOpen] = useState(false)
  // An invitation that still lets someone in, open sign-up or not.
  const [invited, setInvited] = useState(false)
  const navigate = useNavigate()
  // Where the sign-in was asked from — a deep link opened without a session.
  const [searchParams] = useSearchParams()
  const next = safeNext(searchParams.get('next'))
  const invite = searchParams.get('invite')

  useEffect(() => {
    // Asked alongside, and waited for, so the link below the form is there
    // from the first paint rather than pushing the form up a moment later.
    let stale = false
    const signup = api.getSignupStatus(invite)
    async function showForm() {
      const { open, invited } = await signup
      if (stale) return
      setSignupOpen(open)
      setInvited(invited)
      setError(invite && !invited ? 'This invitation is no longer valid.' : '')
      setMode(invited ? 'signup' : 'login')
    }
    // An invitation is for someone new, whoever is signed in on this browser:
    // their session stays until the new account takes its place.
    api.getSetupStatus()
      .then(async ({ needsSetup }) => {
        if (needsSetup && !(await signup).invited) {
          if (!stale) navigate('/onboarding', { replace: true })
        } else {
          await showForm()
        }
      })
      .catch(showForm)
    return () => { stale = true }
  }, [invite])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')

    if (mode === 'setup' || mode === 'signup') {
      if (password.length < 8) {
        setError('Password must be at least 8 characters')
        return
      }
      if (password !== confirm) {
        setError('Passwords do not match')
        return
      }
    }

    setLoading(true)
    try {
      const { token } =
        mode === 'setup'
          ? await api.setup(email, password, setupCode.trim())
          : mode === 'signup'
            ? await api.signup(email, password, invited && invite ? invite : undefined)
            : await api.login(email, password)
      if (startSession(token, email)) {
        // Someone else was signed in here before: a full load, so nothing of
        // theirs still held in memory follows into this session.
        window.location.replace(`${BASE_PATH}${next}`)
        return
      }
      navigate(next, { replace: true })
    } catch (err: any) {
      if (mode === 'signup' && invited && err.status === 403) {
        // Used or revoked since the page opened: back to what is left without it.
        setInvited(false)
        if (!signupOpen) switchTo('login')
      }
      setError(err.message || (mode === 'setup' ? 'Setup failed' : mode === 'signup' ? 'Sign-up failed' : 'Login failed'))
    } finally {
      setLoading(false)
    }
  }

  if (mode === 'loading') {
    return <div className='h-screen w-full bg-bg' />
  }

  const isSetup = mode === 'setup'
  const isSignup = mode === 'signup'
  const isNew = isSetup || isSignup

  function switchTo(to: 'login' | 'signup') {
    setError('')
    setPassword('')
    setConfirm('')
    setMode(to)
  }

  return (
    <div className='flex items-center justify-center h-screen w-full bg-bg'>
      <form
        onSubmit={handleSubmit}
        className='flex flex-col gap-4 w-80 p-8 bg-surface rounded-2xl border border-border shadow-sm'
      >
        <div className='flex items-center gap-2 mb-2'>
          <Sparkles size={22} className='text-accent' />
          <h1 className='text-xl font-semibold text-text-primary'>Jarvis</h1>
        </div>

        {isSetup && (
          <p className='text-sm text-text-muted -mt-1'>
            Create your admin account to get started. This is a one-time setup.
          </p>
        )}
        {isSignup && (
          <p className='text-sm text-text-muted -mt-1'>
            Create your account to get started.
          </p>
        )}

        {error && (
          <div className='text-danger text-sm bg-accent-subtle rounded-lg px-3 py-2'>{error}</div>
        )}

        <input
          type='email'
          placeholder='Email'
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          autoFocus
          className='bg-bg border border-border text-text-primary rounded-xl px-3.5 py-2.5 text-sm focus:border-accent transition-colors'
        />
        <input
          type='password'
          placeholder={isNew ? 'Password (min 8 characters)' : 'Password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={isNew ? 8 : undefined}
          className='bg-bg border border-border text-text-primary rounded-xl px-3.5 py-2.5 text-sm focus:border-accent transition-colors'
        />
        {isNew && (
          <input
            type='password'
            placeholder='Confirm password'
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
            className='bg-bg border border-border text-text-primary rounded-xl px-3.5 py-2.5 text-sm focus:border-accent transition-colors'
          />
        )}
        {isSetup && (
          <>
            <div>
              <input
                type='text'
                placeholder='Setup code (from server logs)'
                value={setupCode}
                onChange={(e) => setSetupCode(e.target.value)}
                required
                autoComplete='off'
                className='w-full bg-bg border border-border text-text-primary rounded-xl px-3.5 py-2.5 text-sm font-mono focus:border-accent transition-colors'
              />
              <p className='text-xs text-text-muted mt-1.5'>
                Run <code className='bg-bg px-1 rounded'>docker compose logs backend | grep setup</code>
              </p>
            </div>
          </>
        )}
        <button
          type='submit'
          disabled={loading}
          className='bg-accent text-white py-2.5 px-4 rounded-xl font-medium hover:bg-accent-hover disabled:opacity-70 transition-colors text-sm'
        >
          {loading
            ? (isNew ? 'Creating account...' : 'Signing in...')
            : (isNew ? 'Create account' : 'Sign in')}
        </button>
        {(signupOpen || invited) && !isSetup && (
          <button
            type='button'
            onClick={() => switchTo(isSignup ? 'login' : 'signup')}
            className='text-xs text-text-muted hover:text-text-primary transition-colors'
          >
            {isSignup ? 'I already have an account' : 'Create an account'}
          </button>
        )}
      </form>
    </div>
  )
}
