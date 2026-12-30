import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { Send, Square, Paperclip, X, FileText, MessageCircleQuestion, Reply, AppWindow, ChevronLeft, ArrowRight, Loader2 } from 'lucide-react'
import AudioButton from './AudioButton'
import AnswerCard, { OptionList, hasOptions } from './AnswerCard'
import ReviewCard from './ReviewCard'
import ModelSelector, { useModelCatalogue } from './ModelSelector'
import { SlashMenu, useSlashMenu } from './SlashMenu'
import { newSetup, routineFrom, RoutinePills, RoutineStrip, type NewRoutine, type RoutineSetup } from './RoutineStrip'
import { api, SECRETS_TOOL, questionsOf, reviewOf, type Attachment, type Effort, type PendingQuestion, type ReplyTo } from '../api'
import type { OutgoingUpload } from '../lib/outbox'
import { drafts, revoke, useDraft, type DraftFile } from '../lib/drafts'
import type { Recording } from '../lib/dictation'

/** What the composer held when a voice message was sent: it goes along. */
export interface VoiceExtras {
  text: string
  files: DraftFile[]
}

interface Props {
  /** `answers` comes only when a question with several parts was stepped
   *  through: one answer per question, keyed by its text. */
  onSend: (text: string, attachments: Attachment[], answers?: Record<string, string>) => void
  /** Takes the send instead of `onSend`, uploads still running and all — the
   *  caller waits for them (Today, which opens the new chat at once). The
   *  image previews become the caller's to revoke. */
  onSendNow?: (text: string, files: OutgoingUpload[]) => void
  /** A voice message sent from elsewhere is being transcribed for this chat:
   *  the composer shows it as if dictated here. */
  transcribing?: boolean
  /** The voice message and whatever else was in the composer — typed text,
   *  attachments (uploads possibly still running) — which the draft gives up
   *  for it. A rejection hands them back to the draft. */
  onSendAudio: (recording: Recording, extras: VoiceExtras) => Promise<void>
  onCancel: () => void
  isProcessing: boolean
  conversationId?: string
  /** Called as the person types (every change; throttle on the caller's side). */
  onTyping?: () => void
  /** Whose draft this composer edits (lib/drafts). Defaults to the chat's
   *  id, so a chat and its Today card share one; with neither, the draft
   *  lasts as long as the composer. */
  draftKey?: string
  autoFocus?: boolean
  /** Focus the input each time this changes to a new truthy value. */
  focusKey?: unknown
  /** Replaces the default prompt. */
  placeholder?: string
  /**
   * What Jarvis is waiting on, when anything: drawn on top of the input, whose
   * text then answers it (see answerFromComposer) — a question's free-form
   * answer, or an approval's "no, do this instead". With options on offer the
   * input dims until touched, so they read as the first way to answer and
   * typing as the other.
   */
  question?: PendingQuestion
  /** A text to review (review_text) is drawn in the conversation, not here: the
   *  input keeps only its role as the other answer — what to change. */
  reviewInChat?: boolean
  /** Tighter chrome for embedding — e.g. a Today card. Drops outer padding,
   *  the width cap and the disclaimer line. */
  compact?: boolean
  initialText?: string
  initialFiles?: File[]
  onInitialFilesConsumed?: () => void
  /** The passage being replied to, drawn at the head of the box; the parent
   *  owns it and sends it with the text (see ChatView.sendMessage). */
  quote?: ReplyTo | null
  onClearQuote?: () => void
  /** What the next message runs on. The picker shows only when a model is given;
   *  the parent owns the choice and sends it with the message. */
  model?: string
  effort?: Effort
  onModelChange?: (model: string) => void
  onEffortChange?: (effort: Effort) => void
  /**
   * Offer to make this a routine instead of a message (RoutineStrip): the
   * pills above an empty composer, then what is typed is its prompt and Send
   * hands it here to be created.
   */
  onCreateRoutine?: (routine: NewRoutine) => Promise<void>
  /** Start with the routine's settings open, of this kind (`?routine=` from the Routines page). */
  routineKind?: 'cron' | 'webhook' | null
}

export default function ChatInput({ onSend, onSendNow, transcribing: transcribingElsewhere, onSendAudio, onCancel, isProcessing, conversationId, onTyping, draftKey, autoFocus, focusKey, placeholder, question, reviewInChat, compact, initialText, initialFiles, onInitialFilesConsumed, quote, onClearQuote, model, effort = 'default', onModelChange, onEffortChange, onCreateRoutine, routineKind }: Props) {
  const noModel = useModelCatalogue().connected?.length === 0
  const [ownKey] = useState(() => `tmp:${Math.random().toString(36).slice(2)}`)
  const key = draftKey ?? conversationId ?? ownKey
  const keyRef = useRef(key)
  keyRef.current = key
  // Text, files and transcriptions are the chat's, not the composer's: they
  // stay with it when another chat is opened, and what finishes meanwhile
  // lands there.
  const draft = useDraft(key)
  const input = draft.text
  const files = draft.files
  const setInput = (text: string) => drafts.setText(key, text)
  const transcribing = !!transcribingElsewhere || draft.transcribing > 0
  // A fresh quote is an invitation to type under it.
  useEffect(() => {
    if (quote) textareaRef.current?.focus()
  }, [quote])
  const [routine, setRoutine] = useState<RoutineSetup | null>(() => (onCreateRoutine && routineKind ? newSetup(routineKind) : null))
  const [routineError, setRoutineError] = useState('')
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    if (onCreateRoutine && routineKind) setRoutine(newSetup(routineKind))
  }, [routineKind])
  const [audioActive, setAudioActive] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Several questions are answered one at a time: the input holds the answer
  // to the one on screen, the others wait here until the last one is sent.
  const questions = question ? questionsOf(question) : []
  const multi = questions.length > 1
  const [step, setStep] = useState(0)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  useEffect(() => {
    setStep(0)
    setAnswers({})
  }, [question?.request_id])
  const current = questions[Math.min(step, questions.length - 1)]
  const lastStep = !multi || step >= questions.length - 1

  // Moving keeps what the input holds as this question's answer, and brings
  // back what the next one had, if it was answered before.
  function goToStep(i: number, value = input) {
    if (!current || i < 0 || i >= questions.length) return
    setAnswers((a) => ({ ...a, [current.question]: value.trim() }))
    setInput(answers[questions[i].question] ?? '')
    setStep(i)
    setTimeout(() => textareaRef.current?.focus(), 0)
  }

  // An option picked sets the input's value: pick and type are one field, so
  // Send, dictation and attach work the same either way. One of several
  // questions moves straight on — the pick IS the answer to it, as the CLI's
  // own picker does. A multi-select toggles its label in a comma list instead.
  function pickOption(label: string) {
    const typed = input.trim()
    if (current?.multiSelect) {
      const picked = typed ? typed.split(', ') : []
      setInput((picked.includes(label) ? picked.filter((l) => l !== label) : [...picked, label]).join(', '))
    } else if (typed === label) {
      setInput('') // tapping the chosen one again clears it
    } else if (!lastStep) {
      return goToStep(step + 1, label)
    } else {
      setInput(label)
    }
    setTimeout(() => textareaRef.current?.focus(), 0)
  }

  // Auto-focus textarea when requested (e.g. new empty conversation)
  useEffect(() => {
    if (autoFocus) {
      // Delay slightly for mobile keyboards to be ready
      setTimeout(() => textareaRef.current?.focus(), 100)
    }
  }, [autoFocus])
  useEffect(() => {
    if (!focusKey) return
    setTimeout(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    }, 50)
  }, [focusKey])

  // Text handed over (a share, "Edit in chat") joins a draft already there
  // rather than wiping it — once: it is not added again if already in.
  useEffect(() => {
    if (!initialText) return
    const current = drafts.get(key).text
    if (!current.trim()) setInput(initialText)
    else if (!current.includes(initialText)) setInput(`${current}\n${initialText}`)
  }, [initialText])

  // The box fits what it holds, up to a cap — typed, dictated, or a draft
  // come back to. Hidden (its pane switched off) it measures nothing, and is
  // left at its natural height rather than pinned to 0 — then measured again
  // once it shows, or whenever its width changes (a pane opening, the phone
  // turning), which rewraps the same text onto more or fewer lines.
  const fit = useCallback(() => {
    const t = textareaRef.current
    if (!t) return
    t.style.height = 'auto'
    if (t.scrollHeight) t.style.height = `${Math.min(t.scrollHeight, 200)}px`
  }, [])
  useLayoutEffect(fit, [input, fit])
  useEffect(() => {
    const t = textareaRef.current
    if (!t || typeof ResizeObserver === 'undefined') return
    let width = -1
    const observer = new ResizeObserver(([entry]) => {
      // Only the width: the height is ours to set, and reacting to it would loop.
      if (entry.contentRect.width === width) return
      width = entry.contentRect.width
      fit()
    })
    observer.observe(t)
    return () => observer.disconnect()
  }, [fit])

  // Handle initial files from share intent
  useEffect(() => {
    if (initialFiles && initialFiles.length > 0) {
      addFiles(initialFiles)
      onInitialFilesConsumed?.()
    }
  }, [initialFiles])

  function addFiles(newFiles: File[]) {
    drafts.addFiles(key, newFiles, conversationId)
  }

  async function createRoutine(setup: RoutineSetup) {
    const made = routineFrom(setup, input)
    if (typeof made === 'string') return setRoutineError(made)
    setCreating(true)
    try {
      await onCreateRoutine!(made)
      revoke(drafts.take(key).files)
      setRoutine(null)
      setRoutineError('')
    } catch (err) {
      setRoutineError((err as Error).message || 'Could not create it')
    } finally {
      setCreating(false)
    }
  }

  // When the last message went out: a Stop pressed within a second of it is
  // the same gesture as the Send (a double click, a second tap), not a
  // decision to stop — it would cut the turn off before a word is written.
  const lastSentAt = useRef(0)

  function handleSend() {
    if (routine && !question) {
      if (!creating) createRoutine(routine)
      return
    }
    const attachments = files
      .filter(f => f.uploaded)
      .map(f => f.uploaded!)

    if (multi) {
      if (!input.trim()) return
      if (!lastStep) return goToStep(step + 1)
      onSend(input, attachments, { ...answers, [current.question]: input.trim() })
    } else if (onSendNow) {
      const sending = files.filter(f => !f.error)
      if (!input.trim() && sending.length === 0) return
      onSendNow(input, sending)
      lastSentAt.current = Date.now()
      // The previews of what is sent are the caller's now.
      revoke(drafts.take(key).files.filter(f => f.error))
      return
    } else {
      if (!input.trim() && attachments.length === 0) return
      onSend(input, attachments)
    }
    lastSentAt.current = Date.now()
    revoke(drafts.take(key).files)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (slash.onKeyDown(e)) return
    const isMobile = navigator.maxTouchPoints > 0
    if (e.key === 'Enter' && !e.shiftKey && !isMobile) {
      e.preventDefault()
      handleSend()
    }
  }

  // Both are bound to this chat's draft when the recording stops: a
  // transcription still running when another chat is opened finishes into
  // this one, never into the composer on screen.
  async function handleVoice(recording: Recording) {
    const k = key
    const taken = drafts.take(k)
    try {
      await drafts.track(k, onSendAudio(recording, taken))
      revoke(taken.files)
    } catch (err) {
      drafts.restore(k, taken)
      window.__jarvisToast?.error("Couldn't send the voice message — what you had attached is back in the box.")
      throw err
    }
  }

  // Where the cursor was in this chat's text when recording started — a
  // textarea keeps its selection after losing focus to the mic — which is
  // where the words go.
  const caretRef = useRef<{ key: string; start: number; end: number; text: string } | null>(null)
  const onAudioActive = useCallback((active: boolean) => {
    const t = textareaRef.current
    if (active && t) caretRef.current = { key: keyRef.current, start: t.selectionStart, end: t.selectionEnd, text: t.value }
    setAudioActive(active)
  }, [])

  async function handleTranscribeOnly(recording: Recording) {
    const k = key
    const caret = caretRef.current?.key === k ? caretRef.current : undefined
    const res = await drafts.track(k, api.transcribeAudio(recording))
    if (!res?.transcript?.trim()) return
    const end = drafts.insertText(k, res.transcript.trim(), caret)
    setTimeout(() => {
      const t = textareaRef.current
      if (!t || keyRef.current !== k) return
      t.focus()
      t.setSelectionRange(end, end)
    }, 0)
  }

  function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData.items
    const pastedFiles: File[] = []
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file) pastedFiles.push(file)
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault()
      addFiles(pastedFiles)
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    const dropped = Array.from(e.dataTransfer.files)
    if (dropped.length > 0) addFiles(dropped)
  }

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(true)
  }

  const hasFiles = files.length > 0
  const allUploaded = files.every(f => f.uploaded || f.error)
  const hasContent = !!input.trim() || files.some(f => f.uploaded || (onSendNow && !f.error))

  // A question Jarvis asked (not a tool approval): its options are drawn on the
  // input, and picking one sets the input's value — the input IS the answer,
  // and the composer's own Send confirms it. While nothing is picked or typed
  // the input dims, so the options read as the first way to answer.
  const asksQuestion = questions.length > 0
  // A text to send, editable above (ReviewCard): typing here asks for changes.
  const reviewing = !!question && !!reviewOf(question)
  // A tool call waiting for a yes: typing is the other way to answer it.
  const approval = !!question && !asksQuestion && !reviewing
  const dimInput = asksQuestion && hasOptions(question!) && !input.trim() && !hasFiles && !audioActive
  const effectivePlaceholder =
    asksQuestion ? (hasOptions(question!) ? 'Or type your own answer…' : 'Your answer…')
    : reviewing ? 'Or tell Jarvis what to change…'
    : question?.tool_name === SECRETS_TOOL ? 'Or reply here (never the secret itself)…'
    : approval ? 'Or tell Jarvis what to do instead…'
    : routine ? 'What should Jarvis do on each run?'
    : placeholder ?? 'How can I help you today?'
  // Commands start a message; an answer to what Jarvis asked is not one.
  const slash = useSlashMenu(input, !question, (v) => {
    setInput(v)
    setTimeout(() => textareaRef.current?.focus(), 0)
  })
  // Mic shows beside Send even with text typed: what is said then goes into
  // the box where the cursor was (textOnly), to be read over and sent.
  // Send stays available while Claude works: the message is steered into the
  // running turn (Stop shows to its left in that case).
  const showMic = !audioActive && !transcribing
  // Before the last of several questions, the same button (and Enter) moves on.
  const showSend = !audioActive && !transcribing && hasContent && (!hasFiles || allUploaded || !!onSendNow)
  const showCancel = isProcessing && !audioActive

  return (
    <div
      className={compact ? '' : 'px-4 md:px-6 pb-4 pt-2'}
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragLeave={() => setDragOver(false)}
    >
      <div className={compact ? '' : 'max-w-3xl mx-auto'}>
        {onCreateRoutine && !routine && !question && !input.trim() && !hasFiles && (
          <RoutinePills onPick={(kind) => { setRoutine(newSetup(kind)); setRoutineError(''); textareaRef.current?.focus() }} />
        )}
        <div className={`relative bg-surface border rounded-2xl shadow-sm transition-colors ${dragOver ? 'border-accent bg-accent/5' : question ? 'border-warning/50 focus-within:border-warning' : 'border-border focus-within:border-text-muted'}`}>
          {slash.open && (
            <SlashMenu items={slash.items} active={slash.active} onHover={slash.setActive} onPick={slash.pick} />
          )}
          {noModel && onModelChange && !question && (
            <p className='border-b border-border px-4 py-2.5 text-[13px] text-text-secondary' data-testid='no-model'>
              No model is connected, so Jarvis can't answer yet.{' '}
              <Link to='/settings/customize' className='font-medium text-accent hover:underline'>Connect one in Settings</Link>
            </p>
          )}
          {asksQuestion && question && (
            <div className='border-b border-warning/30 bg-warning/5 px-4 py-2.5 rounded-t-2xl animate-fade-in' data-testid='answer-card' data-request-id={question.request_id}>
              <div className='mb-1.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-warning/80'>
                <MessageCircleQuestion size={11} /> Jarvis asks
                {multi && (
                  <span className='ml-auto flex items-center gap-1 font-medium normal-case tracking-normal text-text-muted'>
                    {step > 0 && (
                      <button
                        type='button'
                        onClick={() => goToStep(step - 1)}
                        aria-label='Previous question'
                        title='Previous question'
                        className='rounded p-0.5 transition-colors hover:text-text-primary'
                      >
                        <ChevronLeft size={12} />
                      </button>
                    )}
                    <span data-testid='question-step'>
                      {current.header ? `${current.header} · ` : ''}{step + 1} of {questions.length}
                    </span>
                  </span>
                )}
              </div>
              <OptionList
                questions={[current]}
                selectedOf={(q) => (!input.trim() ? [] : q.multiSelect ? input.trim().split(', ') : [input.trim()])}
                onPick={(_q, label) => pickOption(label)}
                disabled={audioActive}
              />
            </div>
          )}
          {reviewing && conversationId && !reviewInChat && (
            <ReviewCard conversationId={conversationId} question={question!} />
          )}
          {approval && conversationId && (
            <AnswerCard conversationId={conversationId} question={question!} variant='strip' />
          )}
          {routine && !question && (
            <RoutineStrip setup={routine} onChange={(r) => { setRoutine(r); setRoutineError('') }} onClose={() => { setRoutine(null); setRoutineError('') }} error={routineError} />
          )}
          {quote && (
            <div data-testid='composer-quote' className='flex items-start gap-2.5 border-b border-border px-4 pt-3 pb-2.5'>
              {/* From a message of the chat, or handed over by its app. */}
              {quote.message_id
                ? <Reply size={14} className='mt-0.5 shrink-0 text-accent' />
                : <AppWindow size={14} className='mt-0.5 shrink-0 text-accent' aria-label='From the app' />}
              <p className='min-w-0 flex-1 border-l-2 border-accent/50 pl-2.5 text-[13px] leading-snug text-text-secondary line-clamp-3'>
                {quote.text}
              </p>
              <button
                type='button'
                onClick={onClearQuote}
                aria-label='Remove quote'
                className='shrink-0 rounded p-0.5 text-text-muted transition-colors hover:text-text-primary'
              >
                <X size={14} />
              </button>
            </div>
          )}
          <div className={dimInput ? 'opacity-50 transition-opacity hover:opacity-100 focus-within:opacity-100' : 'transition-opacity'}>
          {/* File previews */}
          {hasFiles && (
            <div className="flex flex-wrap gap-2 px-4 pt-3">
              {files.map((f) => (
                <div key={f.key} className="relative group" title={f.name}>
                  {f.preview ? (
                    <div className="w-16 h-16 rounded-lg overflow-hidden border border-border">
                      <img src={f.preview} alt={f.name} className="w-full h-full object-cover" />
                    </div>
                  ) : (
                    <div className="w-16 h-16 rounded-lg border border-border bg-bg flex flex-col items-center justify-center gap-1 px-1">
                      <FileText size={16} className="text-text-muted shrink-0" />
                      <span className="text-[9px] text-text-muted truncate w-full text-center">{f.name.split('.').pop()}</span>
                    </div>
                  )}
                  {/* Upload state overlay */}
                  {!f.uploaded && !f.error && (
                    <div className="absolute inset-0 bg-black/40 rounded-lg flex items-center justify-center">
                      <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    </div>
                  )}
                  {f.error && (
                    <div className="absolute inset-0 bg-danger/40 rounded-lg flex items-center justify-center">
                      <span className="text-white text-[10px]">Error</span>
                    </div>
                  )}
                  {/* Remove button */}
                  <button
                    onClick={() => drafts.removeFile(key, f.key)}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-surface border border-border rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <X size={10} className="text-text-muted" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Textarea row — full width */}
          <div className="px-4 pt-3 pb-1">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => {
                setInput(e.target.value)
                onTyping?.()
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onFocus={() => setTimeout(() => textareaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300)}
              placeholder={effectivePlaceholder}
              disabled={audioActive || transcribing}
              rows={1}
              className="w-full resize-none max-h-[200px] overflow-y-auto bg-transparent text-text-primary placeholder:text-text-muted text-sm leading-relaxed focus:outline-none disabled:opacity-50"
            />
          </div>

          {/*
            No `accept` — the picker takes anything. Drag-drop and paste always
            did (both hand `addFiles` whatever they're given) and the backend has
            no type allowlist either, so the whitelist here only made the attach
            button the one route that refused a file the rest of the stack would
            have accepted. Size is the real limit: 100MB, reported per file.
          */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const selected = Array.from(e.target.files || [])
              if (selected.length > 0) addFiles(selected)
              e.target.value = ''
            }}
          />

          {/* Bottom bar — attach and model left, actions right */}
          <div className="flex items-center justify-between px-2 pb-2">
            <div className="flex items-center gap-0.5 min-w-0">
              <button
                onClick={() => fileInputRef.current?.click()}
                className="p-2 rounded-xl text-text-muted hover:text-text-primary hover:bg-bg transition-colors disabled:opacity-30"
                title="Attach file"
              >
                <Paperclip size={16} />
              </button>
              {/* Not while answering: an answer continues the turn that asked,
                  on whatever it runs on — it is not a new message. */}
              {!noModel && model && !question && onModelChange && onEffortChange && (
                <ModelSelector model={model} effort={effort} onModelChange={onModelChange} onEffortChange={onEffortChange} subtle />
              )}
            </div>

            <div className="flex items-center gap-1">
              {transcribing && (
                <div data-testid='composer-transcribing' className="flex items-center gap-2 text-text-muted h-8">
                  <Loader2 size={16} className="animate-spin" />
                  <span className="text-xs">Transcribing…</span>
                </div>
              )}
              {/* AudioButton always mounted to preserve state; visible when idle mic or actively recording */}
              <div className={showMic || audioActive ? '' : 'hidden'}>
                <AudioButton
                  onAudioReady={multi ? handleTranscribeOnly : handleVoice}
                  onTranscribeReady={handleTranscribeOnly}
                  onActiveChange={onAudioActive}
                  textOnly={!!input.trim()}
                />
              </div>
              {/* Stop sits left of Send, never the other way round: Send has to
                  keep the same spot whether or not a turn is running, otherwise
                  stacking a message while Claude works lands on Stop instead. */}
              {showCancel && (
                <button
                  onClick={() => { if (Date.now() - lastSentAt.current >= 1000) onCancel() }}
                  className="p-2 rounded-xl bg-danger text-white hover:opacity-90 transition-opacity"
                  title="Stop"
                >
                  <Square size={16} fill="currentColor" />
                </button>
              )}
              {/* While a turn runs, Send keeps its spot even with nothing to
                  send (greyed out): otherwise Stop slides into it, and a
                  double click on Send stops the answer it just asked for. */}
              {(showSend || showCancel) && (
                <button
                  onClick={handleSend}
                  disabled={!showSend}
                  className={`p-2 rounded-xl text-white disabled:opacity-30 transition-colors ${question ? 'bg-warning hover:opacity-90' : 'bg-accent hover:bg-accent-hover'}`}
                  title={!lastStep ? 'Next' : asksQuestion ? 'Answer' : reviewing ? 'Ask for changes' : approval ? 'Reply instead' : 'Send'}
                >
                  {lastStep ? <Send size={16} /> : <ArrowRight size={16} />}
                </button>
              )}
            </div>
          </div>
          </div>
        </div>
        {!compact && (
          <p className="text-center text-[11px] text-text-muted mt-2">
            Jarvis can make mistakes. Double-check important info.
          </p>
        )}
      </div>
    </div>
  )
}
