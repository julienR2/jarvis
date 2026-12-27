---
name: whisper
description: Transcribe audio (speech-to-text) using the local self-hosted speech-to-text service bundled with Jarvis. Use when the user asks to transcribe with Whisper, or wants local/offline/private speech-to-text that does not call an external API.
allowed-tools: Bash, Read, Write
---

# Whisper Skill — Local Speech-to-Text

Transcribe audio files with the self-hosted speech-to-text service that ships with Jarvis. It runs on the machine Jarvis runs on — no external API, no API key of its own, nothing leaves the box. Prefer this when the user explicitly asks for Whisper or wants private/local transcription; otherwise the `elevenlabs` skill is the cloud alternative (it adds speaker labels and timestamps).

The name is historical: the service used to be Whisper, and now runs NVIDIA Parakeet v3, which is faster and more accurate on this CPU.

## Transcribe an audio file

Go through the backend, which passes the file to the service (not reachable directly on every install):

```bash
curl -s -X POST "$BACKEND_URL/internal/transcribe" \
  -H "X-Internal-Secret: $INTERNAL_SECRET" \
  -F 'audio_file=@"/path/to/audio.m4a"'
```

The answer is JSON: `{"transcript": "…"}`, or `{"error": "…"}` on failure. The path of a shared/attached file is given to you in the prompt (under `[Attached file: ...]`) — pass that exact path to `audio_file`.

There is no translation, forced language, timestamps or subtitle output. For subtitles or speaker labels, use the `elevenlabs` skill.

## Notes

- Model: NVIDIA Parakeet TDT 0.6B v3, on CPU. 25 European languages, English and French among them, detected automatically.
- Supported formats: mp3, wav, m4a, ogg, flac, webm, mp4 and more (ffmpeg-backed). Long recordings are cut at pauses and transcribed piece by piece.
- Limits: 100 MB per file, and a request fails if it takes more than 5 minutes. For a big file or several hours of audio, split it first and transcribe the parts in order:
  `ffmpeg -i in.mp4 -vn -ac 1 -b:a 48k -f segment -segment_time 1800 part%03d.mp3`
- This is the same engine the backend uses for voice input.
- `/internal` only answers from inside Jarvis. Code that runs elsewhere (a phone, a watch, a device) transcribes through Jarvis's public `POST /api/conversations/audio` with an API key — `jarvis-api` skill.
