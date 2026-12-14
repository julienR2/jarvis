---
name: elevenlabs
description: Transcribe audio (speech-to-text) and synthesize speech (text-to-speech) via the ElevenLabs API. Use when the user mentions ElevenLabs, transcription, speech-to-text, STT, text-to-speech, TTS, or asks to convert audio to text or generate spoken audio.
allowed-tools: Bash, Read, Write
---

# ElevenLabs Skill

Transcription and voice synthesis via ElevenLabs.

## Credentials

Uses the **`elevenlabs`** connector → sets `$ELEVENLABS_API_KEY`. Load it per *Connectors* in CLAUDE.md, in the same shell block as the commands that use it.

- **API base:** `https://api.elevenlabs.io/v1`
- **Auth header:** `xi-api-key: ${ELEVENLABS_API_KEY}`

Voice input in Jarvis is transcribed locally (the `stt` service — see the `whisper` skill); the backend falls back to ElevenLabs only when that fails. This skill is for ad-hoc transcription / synthesis work outside that flow.

Not the way to give an app or a device speech-to-text: an app in Jarvis uses `jarvis.transcribe` (`apps` skill), a device outside sends its audio to Jarvis (`jarvis-api` skill). Use this skill only when the user asks for ElevenLabs, or needs what Jarvis's own engine lacks (speaker labels, timestamps, speech synthesis).

---

## Speech-to-text (transcription)

### Transcribe an audio file

```bash
curl -s -X POST https://api.elevenlabs.io/v1/speech-to-text \
  -H "xi-api-key: ${ELEVENLABS_API_KEY}" \
  -F "model_id=scribe_v1" \
  -F "file=@/path/to/audio.mp3"
```

Returns JSON with `text`, `language_code`, and per-word timestamps.

Supported formats: mp3, wav, m4a, ogg, flac, webm, mp4 (audio track), up to ~25 MB / ~3 hours.

### Useful options

- `language_code=en` — force a language instead of auto-detect
- `diarize=true` — speaker labels on each word
- `tag_audio_events=true` — tag laughter, music, etc.

---

## Text-to-speech

### Synthesize speech to a file

```bash
VOICE_ID="21m00Tcm4TlvDq8ikWAM"   # "Rachel" — default voice
curl -s -X POST "https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}" \
  -H "xi-api-key: ${ELEVENLABS_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello, this is Jarvis.","model_id":"eleven_multilingual_v2"}' \
  --create-dirs --output "$WORKSPACE_DIR/uploads/$JARVIS_CONVERSATION_ID/speech.mp3"
```

Then reference it in your reply with a markdown link — see CLAUDE.md for the literal path format the chat detects.

### List available voices

```bash
curl -s https://api.elevenlabs.io/v1/voices \
  -H "xi-api-key: ${ELEVENLABS_API_KEY}"
```

---

## Models

| Model | Use case |
|---|---|
| `scribe_v1` | Speech-to-text — high quality, multilingual |
| `eleven_multilingual_v2` | TTS — best multilingual quality |
| `eleven_turbo_v2_5` | TTS — low latency, cheaper |
| `eleven_flash_v2_5` | TTS — lowest latency |

## Notes

- Quota is shared across STT and TTS. Check current usage: `GET /v1/user/subscription`.
- For long files, prefer the WebSocket streaming API (not covered here) to avoid 25 MB upload limits.
- Free tier voices are limited; premium voices need a paid subscription.
