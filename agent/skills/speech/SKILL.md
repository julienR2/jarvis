---
name: speech
description: Transcribe audio (speech-to-text) with the private speech service bundled with Jarvis, and synthesize speech (text-to-speech) or get speaker labels and timestamps with ElevenLabs. Use when the user asks to transcribe or convert audio to text, wants subtitles, wants spoken audio generated from text, or mentions STT, TTS, Whisper, ElevenLabs, or local/offline/private transcription.
allowed-tools: Bash, Read, Write
---

# Speech — transcription and voice

| The need | Use |
|---|---|
| A transcript | the bundled service: private, no key, nothing leaves the machine Jarvis runs on |
| Speaker labels, timestamps, subtitles, a forced language, a language outside Europe | ElevenLabs |
| Spoken audio from text | ElevenLabs |
| The user names one of them | that one ("Whisper" means the bundled service) |

This is for a file you are given. An app in Jarvis uses `jarvis.transcribe`
(`apps` skill); a phone, a watch or a device outside sends its audio to Jarvis with
an API key (`jarvis-api` skill). Don't wire either to ElevenLabs.

## Transcribe with the bundled service

Go through the backend, which passes the file to the service (not reachable
directly on every install):

```bash
curl -s -X POST "$BACKEND_URL/internal/transcribe" \
  -H "X-Internal-Secret: $INTERNAL_SECRET" \
  -F 'audio_file=@"/path/to/audio.m4a"'
```

The answer is `{"transcript": "…"}`, or `{"error": "…"}` on failure. For a file
attached to the chat, pass the exact path given in the prompt (`[Attached file: ...]`).

- **Model:** NVIDIA Parakeet TDT 0.6B v3, on CPU (it replaced Whisper: faster and
  more accurate here). 25 European languages, English and French among them,
  detected automatically. No translation. It is also what transcribes voice input,
  where the backend falls back to ElevenLabs if it fails.
- **Formats:** mp3, wav, m4a, ogg, flac, webm, mp4 and more (anything ffmpeg
  reads). Long recordings are cut at pauses and transcribed piece by piece.
- **Limits:** 100 MB per file, 5 minutes per request. Split a big file, or several
  hours of audio, and transcribe the parts in order:
  `ffmpeg -i in.mp4 -vn -ac 1 -b:a 48k -f segment -segment_time 1800 part%03d.mp3`

## ElevenLabs

Uses the **`elevenlabs`** connector → sets `$ELEVENLABS_API_KEY`. Load it per *Connectors* in CLAUDE.md, in the same shell block as the commands that use it.
Without that connector, say what needs it and ask the user to add it.

The API is `https://api.elevenlabs.io/v1`, with the header `xi-api-key`. One quota
covers transcription and synthesis: `GET /v1/user/subscription` shows what is left.

### Transcribe

```bash
curl -s -X POST https://api.elevenlabs.io/v1/speech-to-text \
  -H "xi-api-key: ${ELEVENLABS_API_KEY}" \
  -F "model_id=scribe_v1" \
  -F "file=@/path/to/audio.mp3"
```

Returns JSON with `text`, `language_code`, and per-word timestamps. Takes mp3, wav,
m4a, ogg, flac, webm and mp4 (audio track), up to ~25 MB / ~3 hours: split beyond
that, as above. Options, each another `-F`:

- `language_code=en` — force a language instead of auto-detect
- `diarize=true` — speaker labels on each word
- `tag_audio_events=true` — tag laughter, music, etc.

### Synthesize

```bash
VOICE_ID="21m00Tcm4TlvDq8ikWAM"   # "Rachel" — default voice
curl -s -X POST "https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}" \
  -H "xi-api-key: ${ELEVENLABS_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello, this is Jarvis.","model_id":"eleven_multilingual_v2"}' \
  --create-dirs --output "$WORKSPACE_DIR/uploads/$JARVIS_CONVERSATION_ID/speech.mp3"
```

Then reference the file in your reply with a markdown link (CLAUDE.md, *File
output*, for the literal path the chat detects).

- **Models:** `eleven_multilingual_v2` (best multilingual quality),
  `eleven_turbo_v2_5` (low latency, cheaper), `eleven_flash_v2_5` (lowest latency).
- **Voices:** `GET /v1/voices` lists them. The free tier has few; premium ones need
  a paid subscription.
