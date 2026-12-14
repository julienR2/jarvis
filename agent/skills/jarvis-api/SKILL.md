---
name: jarvis-api
description: How something outside Jarvis talks to it over HTTP — a phone app, a watch (Pebble), an ESP32 or other device, a script, n8n, a Shortcut. Covers the credentials (API key, webhook token), transcribing audio through Jarvis's own speech-to-text, sending a message or a voice message to a chat, and running a routine. Use when building anything that runs outside Jarvis and must send it text or audio, when a device should record and have Jarvis transcribe, or when the user asks what Jarvis's API can do.
allowed-tools: Bash, Read
---

# Jarvis's public API

What lives **outside** Jarvis (a phone, a watch, a microcontroller, a script on
another machine) reaches it at `https://<jarvis public host>/api/…` — the
address the user opens Jarvis at; ask if you don't know it. You can't call
these routes yourself: from inside Jarvis you use `$BACKEND_URL/internal/*`
(CLAUDE.md), and an audio file you are given is transcribed with the `whisper`
skill. This page is for the code you write that runs elsewhere.

You can read none of Jarvis's code, so don't guess at routes: what is not here
doesn't exist for outside callers. Say so rather than invent one, or build
around it (a connector proxy, a webhook).

## Credentials — pick the narrowest

| | Reaches | How the device gets it |
|---|---|---|
| **Webhook token** | one routine: fires it, `?sync=1` waits for its answer | in the webhook's URL (`routines` skill) |
| **API key** | everything the user's account can do — every route below | the user creates it in **Settings → API keys** and pastes it into the device's settings. You cannot create one, and should never ask for it to be pasted into a chat |
| App token | connector proxies only (`apps` skill) | the URL an app is opened with — for apps inside Jarvis, not devices |

An API key goes in `Authorization: Bearer <key>` (a `?token=<key>` query
parameter works too, for clients that can't set headers — but it ends up in
logs, so prefer the header). Suggest one key per device, named after it
("Pebble", "Kitchen ESP32"), so it can be revoked alone. A missing or wrong key
answers `401 {"error":"Unauthorized"}`.

Prefer a webhook when the device only ever needs one thing done (send a
sentence, get an answer back). Use an API key when it needs a route a webhook
doesn't cover — transcription, first of all.

## Transcribe audio — `POST /api/conversations/audio`

Speech-to-text only: nothing is posted anywhere, no chat is involved. The same
call the web app makes when the user records into a composer.

```bash
curl -s -X POST "https://<jarvis public host>/api/conversations/audio" \
  -H "Authorization: Bearer $JARVIS_API_KEY" \
  -F "file=@turn.wav"
# → {"transcript":"Remind me to call the garage tomorrow at eight"}
```

- **Body:** `multipart/form-data`, one file part (named `file` by convention;
  the first file is taken). Any format ffmpeg reads: WAV, webm/opus, ogg, m4a,
  mp3, flac… A device with raw PCM should wrap it in a WAV header (16 kHz,
  16-bit, mono is plenty — about 32 KB per second).
- **Size:** up to 100 MB. Long recordings are fine; they are cut at pauses.
- **Engine:** Jarvis's local speech-to-text (Parakeet, on the server's CPU,
  ~1 s for a short turn). If it fails and the `elevenlabs` connector is set
  up, ElevenLabs is tried on the server. The device never holds a
  speech-to-text key.
- **Languages:** 25 European ones, English and French among them, detected
  per recording. No language hint, timestamps or speaker labels — for those,
  the `elevenlabs` skill (from inside Jarvis).
- **Answers:** `200 {"transcript": "…"}` · `400 {"error":"No audio file"}` ·
  `400 {"error":"No speech detected"}` (silence: treat it as "nothing heard",
  not as a failure) · `502 {"error":"…"}` (the engines failed; retry or fall
  back) · `401`.
- Synchronous: the answer comes when the transcript is ready. Silence before
  the first word costs time and, with ElevenLabs, can produce invented text —
  trim it on the device if you can.

The usual voice loop for a device: record → this route → show the user what
was heard → send the text on, to a webhook (one routine handles every turn,
the Pebble's way) or to a chat (below).

## Send to a chat

Needs the chat's id (`$JARVIS_CONVERSATION_ID` in the chat you are working
from, or the user's pick).

**Text** — `POST /api/conversations/<id>/messages`, JSON
`{"content": "…"}`. It shows as the user's message and the chat answers it
as if typed. Returns at once with `{"id", "message"}` (the posted message);
the answer arrives in the chat, not in the response — a device that needs the answer back should use a webhook with
`?sync=1` instead.

**Voice** — `POST /api/conversations/<id>/audio`, multipart with the audio
file (plus an optional `text` field *before* the file, prepended to the
transcript). Transcribes as above, posts the transcript as the user's
message (marked as dictated) and answers
`{"message": {…the posted message…}}`; the chat then answers in the chat.
A failed transcription is answered with its error and also shown in the chat.

## Run a routine — webhooks

`POST /api/hooks/<token>/trigger` with a JSON body, no other auth.
`?sync=1` waits and returns `{"ok":true,"response":"<the run's answer>"}`
(504 if it takes too long). The body becomes the run's `Webhook payload`, and
the routine's `user_message_key` field (e.g. `message`) shows as the user's
message in its thread. JSON only, 1 MB at most, and every byte of it lands in
the prompt — **never send audio here**: transcribe first, send the text.
Creating webhooks, `thread_key`, `/cancel`: the `routines` skill.

## Not available from outside

- Streaming audio while it is spoken (the web app's live dictation) — send
  whole recordings.
- Speaking an answer (text-to-speech): there is no route; a device that needs
  audio back goes through the `elevenlabs` connector's proxy, or you
  generate the audio inside Jarvis with the `elevenlabs` skill.
- An app inside Jarvis transcribing audio: its app token can't reach
  `/conversations/audio`. Use the `elevenlabs` connector's proxy (`apps` and
  `connectors` skills), or tell the user this is missing.
