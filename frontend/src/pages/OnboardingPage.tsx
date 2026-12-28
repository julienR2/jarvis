import { useState, useEffect, useRef } from 'react'
import { BASE_PATH } from '../base'
import { useNavigate } from 'react-router-dom'
import {
  Sparkles,
  ArrowRight,
  ArrowLeft,
  Eye,
  EyeOff,
  Cpu,
  MessageCircle,
  Zap,
  Clock,
  Globe,
  Mic,
  Puzzle,
  X,
} from 'lucide-react'
import { api } from '../api'
import { startSession } from '../lib/accountState'
import { AccessCards, useConnection } from '../components/ConnectionPage'

type Step = 'welcome' | 'account' | 'model' | 'launching'

const ONBOARDING_PROMPT = `[ONBOARDING] A new user just finished setting up Jarvis for the first time.

Welcome them warmly and:
1. Introduce yourself briefly — you're Jarvis, their personal AI assistant running on their own server
2. Ask a couple of **optional**, low-pressure questions (their name, what they do, interests) — make very clear these are optional and they can skip
3. Give a concise overview of your key capabilities:
   - Chat about anything, get help with tasks
   - Scheduled automations (crons) — e.g. daily briefings, reminders
   - Webhooks for external triggers (connect to other tools)
   - Voice input (just talk instead of typing)
   - Create mini web apps right in the chat
   - Connect third-party services (Gmail, GitHub, Slack, Linear, etc.)
   - Browse and manage files
4. Suggest 2-3 concrete starter ideas tailored for a new user, and ask what sounds interesting
5. Keep it conversational and not overwhelming — let the user drive

This is their very first interaction with you. Make it feel personal and welcoming, not like a manual.`

export default function OnboardingPage() {
  const [step, setStep] = useState<Step>('welcome')
  // null until the backend has said: never offer the admin account on a guess.
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null)
  // Whether one was connected before this visit: the step is then left out.
  const [hasModel, setHasModel] = useState(false)
  const asking = useRef(false)
  const navigate = useNavigate()

  useEffect(() => {
    api.getSetupStatus().then(({ needsSetup: ns, hasModel: hm }) => {
      setNeedsSetup(ns)
      setHasModel(hm)
    }).catch(() => {})
  }, [])

  // Account step state
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [setupCode, setSetupCode] = useState('')
  const [showPassword, setShowPassword] = useState(false)

  // Shared state
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function goToNextAfterWelcome() {
    let setup = needsSetup
    let modelSet = hasModel
    if (setup === null) {
      // Not answered yet, or the call failed: ask again and route on the answer.
      if (asking.current) return
      asking.current = true
      const status = await api.getSetupStatus().catch(() => null)
      asking.current = false
      if (!status) return
      setup = status.needsSetup
      modelSet = status.hasModel
      setNeedsSetup(setup)
      setHasModel(modelSet)
    }
    if (setup) {
      setStep('account')
    } else if (!modelSet) {
      setStep('model')
    } else {
      launchOnboardingChat()
    }
  }

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault()
    setError('')

    if (password.length < 8) {
      setError('Password must be at least 8 characters')
      return
    }
    if (password !== confirm) {
      setError('Passwords do not match')
      return
    }

    setLoading(true)
    try {
      const { token: jwt } = await api.setup(email, password, setupCode.trim())
      if (startSession(jwt, email)) {
        // Someone else's state was loaded with this page; start over without it.
        window.location.reload()
        return
      }
      setNeedsSetup(false)
      if (hasModel) {
        await launchOnboardingChat()
      } else {
        setStep('model')
      }
    } catch (err: any) {
      setError(err.message || 'Account creation failed')
    } finally {
      setLoading(false)
    }
  }

  async function dismissOnboarding() {
    if (localStorage.getItem('token')) {
      await api.completeOnboarding().catch(() => {})
      navigate('/', { replace: true })
    } else {
      navigate('/login', { replace: true })
    }
  }

  async function launchOnboardingChat() {
    setStep('launching')
    try {
      await api.completeOnboarding().catch(() => {})
      const conv = await api.createConversation('Welcome to Jarvis')
      await api.sendMessage(conv.id, ONBOARDING_PROMPT)
      navigate(`/c/${conv.id}`, { replace: true })
    } catch {
      navigate('/', { replace: true })
    }
  }

  const steps: Step[] = ['welcome', ...(needsSetup !== false ? ['account' as Step] : []), ...(!hasModel ? ['model' as Step] : [])]
  const currentIndex = steps.indexOf(step)

  return (
    <div className="h-full w-full bg-bg flex flex-col items-center p-4 overflow-y-auto">
      {/* Close button */}
      {step !== 'launching' && (
        <button
          onClick={dismissOnboarding}
          className="fixed top-4 right-4 p-2 rounded-full text-text-muted hover:text-text-primary hover:bg-surface transition-colors"
          title="Skip onboarding"
        >
          <X size={20} />
        </button>
      )}

      {/* Centred with margins: centred by the parent, a step taller than the
          screen loses its top, which no scrolling reaches. */}
      <div className="my-auto w-full flex flex-col items-center">
        {/* Progress dots */}
        {step !== 'launching' && (
          <div className="flex gap-2 mb-8">
            {steps.map((s, i) => (
              <div
                key={s}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  i === currentIndex
                    ? 'w-8 bg-accent'
                    : i < currentIndex
                      ? 'w-4 bg-accent/40'
                      : 'w-4 bg-border'
                }`}
              />
            ))}
          </div>
        )}

        {/* Step content */}
        <div className="w-full max-w-md">
          {step === 'welcome' && <WelcomeStep onNext={goToNextAfterWelcome} />}

          {step === 'account' && (
            <AccountStep
              email={email}
              setEmail={setEmail}
              password={password}
              setPassword={setPassword}
              confirm={confirm}
              setConfirm={setConfirm}
              setupCode={setupCode}
              setSetupCode={setSetupCode}
              showPassword={showPassword}
              setShowPassword={setShowPassword}
              error={error}
              loading={loading}
              onSubmit={handleCreateAccount}
              onBack={() => { setError(''); setStep('welcome') }}
            />
          )}

          {step === 'model' && <ModelStep onContinue={launchOnboardingChat} onSkip={dismissOnboarding} />}

          {step === 'launching' && <LaunchingStep />}
        </div>
      </div>
    </div>
  )
}

// ── Step Components ──────────────────────────────────────────────────────────

function WelcomeStep({ onNext }: { onNext: () => void }) {
  return (
    <div className="flex flex-col items-center text-center animate-fade-in">
      <img
        src={`${BASE_PATH}/images/jarvis_wave.gif`}
        alt="Jarvis"
        className="w-28 h-28 mb-6 mix-blend-multiply dark:mix-blend-screen"
      />
      <h1 className="text-3xl font-light text-text-primary mb-2">
        Welcome to Jarvis
      </h1>
      <p className="text-text-muted text-sm mb-8 max-w-sm leading-relaxed">
        Your personal AI assistant, running on your own server.
        Private, powerful, and always available.
      </p>

      {/* Feature highlights */}
      <div className="grid grid-cols-2 gap-3 w-full mb-8">
        {[
          { icon: MessageCircle, label: 'Chat & ask anything' },
          { icon: Clock, label: 'Scheduled automations' },
          { icon: Globe, label: 'Web search & browse' },
          { icon: Mic, label: 'Voice input' },
          { icon: Puzzle, label: 'Third-party integrations' },
          { icon: Zap, label: 'Create mini apps' },
        ].map(({ icon: Icon, label }) => (
          <div
            key={label}
            className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-surface border border-border"
          >
            <Icon size={16} className="text-accent shrink-0" />
            <span className="text-xs text-text-secondary">{label}</span>
          </div>
        ))}
      </div>

      <button
        onClick={onNext}
        className="flex items-center gap-2 bg-accent text-white px-6 py-3 rounded-xl font-medium hover:bg-accent-hover transition-colors"
      >
        Get started
        <ArrowRight size={18} />
      </button>
    </div>
  )
}

function AccountStep({
  email, setEmail, password, setPassword, confirm, setConfirm,
  setupCode, setSetupCode,
  showPassword, setShowPassword, error, loading, onSubmit, onBack,
}: {
  email: string; setEmail: (v: string) => void
  password: string; setPassword: (v: string) => void
  confirm: string; setConfirm: (v: string) => void
  setupCode: string; setSetupCode: (v: string) => void
  showPassword: boolean; setShowPassword: (v: boolean) => void
  error: string; loading: boolean
  onSubmit: (e: React.FormEvent) => void
  onBack: () => void
}) {
  return (
    <div className="animate-fade-in">
      <button
        onClick={onBack}
        className="flex items-center gap-1 text-text-muted hover:text-text-primary text-sm mb-4 transition-colors"
      >
        <ArrowLeft size={16} />
        Back
      </button>

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <div className="flex items-center gap-2 mb-1">
          <Sparkles size={20} className="text-accent" />
          <h2 className="text-lg font-semibold text-text-primary">Create your account</h2>
        </div>
        <p className="text-sm text-text-muted mb-5">
          This is your private instance — only you will have access.
        </p>

        {error && (
          <div className="text-danger text-sm bg-accent-subtle rounded-lg px-3 py-2 mb-4">{error}</div>
        )}

        <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
          <input
            type="email"
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoFocus
            className="bg-bg border border-border text-text-primary rounded-xl px-3.5 py-2.5 text-sm focus:border-accent transition-colors outline-none"
          />
          <div className="relative">
            <input
              type={showPassword ? 'text' : 'password'}
              placeholder="Password (min 8 characters)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
              className="w-full bg-bg border border-border text-text-primary rounded-xl px-3.5 py-2.5 pr-10 text-sm focus:border-accent transition-colors outline-none"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary transition-colors"
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
          <input
            type={showPassword ? 'text' : 'password'}
            placeholder="Confirm password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
            className="bg-bg border border-border text-text-primary rounded-xl px-3.5 py-2.5 text-sm focus:border-accent transition-colors outline-none"
          />
          <div>
            <input
              type="text"
              placeholder="Setup code"
              value={setupCode}
              onChange={(e) => setSetupCode(e.target.value)}
              required
              autoComplete="off"
              className="w-full bg-bg border border-border text-text-primary rounded-xl px-3.5 py-2.5 text-sm font-mono focus:border-accent transition-colors outline-none"
            />
            <p className="text-xs text-text-muted mt-1.5">
              Printed in your server logs at startup — run{' '}
              <code className="bg-bg px-1 rounded">docker compose logs backend | grep setup</code>.
              This proves you own the server.
            </p>
          </div>
          <button
            type="submit"
            disabled={loading}
            className="bg-accent text-white py-2.5 px-4 rounded-xl font-medium hover:bg-accent-hover disabled:opacity-70 transition-colors text-sm mt-1 flex items-center justify-center gap-2"
          >
            {loading ? 'Creating account...' : (
              <>
                Create account
                <ArrowRight size={16} />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  )
}

function ModelStep({ onContinue, onSkip }: { onContinue: () => void; onSkip: () => void }) {
  const connection = useConnection()
  return (
    <div className="animate-fade-in">
      <div className="flex items-center gap-2 mb-1">
        <Cpu size={20} className="text-accent" />
        <h2 className="text-lg font-semibold text-text-primary">Connect a model</h2>
      </div>
      <p className="text-sm text-text-muted mb-5">
        Jarvis needs one to answer you. Connect one or more — you can change this later in Settings.
      </p>

      <AccessCards connection={connection} />

      <div className="flex flex-col gap-2 mt-5">
        {connection.connected ? (
          <button
            onClick={onContinue}
            className="bg-accent text-white py-2.5 px-4 rounded-xl font-medium hover:bg-accent-hover transition-colors text-sm flex items-center justify-center gap-2"
          >
            Continue
            <ArrowRight size={16} />
          </button>
        ) : (
          <button
            onClick={onSkip}
            className="text-text-muted hover:text-text-primary text-sm py-2 transition-colors"
          >
            Skip for now
          </button>
        )}
      </div>
    </div>
  )
}

function LaunchingStep() {
  return (
    <div className="flex flex-col items-center text-center animate-fade-in">
      <img
        src={`${BASE_PATH}/images/jarvis_wave.gif`}
        alt="Jarvis"
        className="w-24 h-24 mb-4 mix-blend-multiply dark:mix-blend-screen"
      />
      <h2 className="text-xl font-light text-text-primary mb-2">
        Setting things up...
      </h2>
      <p className="text-text-muted text-sm">
        Starting your first conversation with Jarvis
      </p>
      <div className="mt-6 flex gap-1">
        <div className="w-2 h-2 rounded-full bg-accent animate-pulse" style={{ animationDelay: '0ms' }} />
        <div className="w-2 h-2 rounded-full bg-accent animate-pulse" style={{ animationDelay: '150ms' }} />
        <div className="w-2 h-2 rounded-full bg-accent animate-pulse" style={{ animationDelay: '300ms' }} />
      </div>
    </div>
  )
}
