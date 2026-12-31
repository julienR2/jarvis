#!/usr/bin/env bash
# Regenerates every picture of Jarvis in the README and on the landing page:
# docs/screenshot-*.png and the tour, docs/demo*.{webm,mp4,gif}, dark and light.
#
#   bash e2e/showcase/run.sh        # on the host, from anywhere; about two minutes
#
# 1. In the deploy container: starts the e2e throwaway stack (e2e/stack.sh), swaps
#    its fixtures for the invented content of seed.mjs, shoots the pages (shoot.mjs).
# 2. On the host, through Docker: ffmpeg shrinks the PNGs and crossfades them into
#    the tour. It is the one of the `jarvis-stt` image, which every install builds;
#    FFMPEG_IMAGE names another one.
#
# The host lends its emoji font (EMOJI_FONT; package fonts-noto-color-emoji): the
# container has none, and would draw empty boxes.
#
# To change what is shown, edit seed.mjs; which pages, shoot.mjs; the tour, SCENES
# below. Look at every picture before committing: this repo is public.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
SHOTS="$REPO/e2e/results/showcase" # gitignored

if [ "${1:-}" = --in-container ]; then
  cd "$REPO/e2e"
  # Ports of its own, as shot.sh.
  export E2E_API_PORT=3106 E2E_WEB_PORT=5274 E2E_ENGINE_PORT=3111 E2E_SPARE_PORT=3118 E2E_ROUTER_PORT=3119
  source ./stack.sh
  stack_up || exit 3
  [ -x node_modules/.bin/playwright ] || npm ci --no-audit --no-fund --silent
  # The stack's own state: a mktemp directory, deleted when this exits.
  export SHOWCASE_STATE="$RUN"
  node showcase/shoot.mjs "$SHOTS"
  exit
fi

EMOJI_FONT=${EMOJI_FONT:-/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf}
[ -f "$EMOJI_FONT" ] || { echo "no emoji font at $EMOJI_FONT: install fonts-noto-color-emoji, or set EMOJI_FONT" >&2; exit 1; }

rm -rf "$SHOTS"
mkdir -p "$SHOTS"
cd "$REPO"
timeout 420 docker compose run --rm --entrypoint bash \
  -v "$EMOJI_FONT:/usr/local/share/fonts/emoji.ttf:ro" \
  deploy /jarvis/e2e/showcase/run.sh --in-container

ff() {
  docker run --rm --network none --user "$(id -u):$(id -g)" --entrypoint ffmpeg \
    -v "$REPO:/w" -w /w "${FFMPEG_IMAGE:-jarvis-stt}" -y -loglevel error "$@"
}

SCENES=(home chat app image connectors crons webhooks connection)
HOLD=1.6 # seconds a page is fully on screen
FADE=0.3 # short: fades are nearly all of a GIF's size
FPS=10

for theme in dark light; do
  in="e2e/results/showcase/$theme"
  suffix=''; [ "$theme" = dark ] || suffix=-light

  # 256 colours: a third of the size, no visible difference.
  for shot in app connectors crons webhooks image connection; do
    ff -i "$in/$shot.png" -vf 'split[a][b];[a]palettegen=stats_mode=full:reserve_transparent=0[p];[b][p]paletteuse=dither=floyd_steinberg' \
      -frames:v 1 -update 1 "docs/screenshot-$shot$suffix.png"
  done

  # Each still lasts HOLD+FADE, and each crossfade eats FADE of it.
  inputs=() filter='' prev=v0
  for i in "${!SCENES[@]}"; do
    inputs+=(-loop 1 -framerate "$FPS" -t "$(awk "BEGIN{print $HOLD+$FADE}")" -i "$in/${SCENES[$i]}.png")
    filter+="[$i:v]scale=1920:-2:flags=lanczos,setsar=1,format=yuv444p[v$i];"
  done
  for ((i = 1; i < ${#SCENES[@]}; i++)); do
    filter+="[$prev][v$i]xfade=transition=fade:duration=$FADE:offset=$(awk "BEGIN{print $i*$HOLD}")[x$i];"
    prev="x$i"
  done
  tour="$in/tour.mkv"
  ff "${inputs[@]}" -filter_complex "${filter%;}" -map "[$prev]" -c:v libx264 -qp 0 -preset veryfast "$tour"

  # The site plays the video (webm, mp4 for Safari); GitHub shows only the GIF.
  ff -i "$tour" -c:v libvpx-vp9 -crf 38 -b:v 0 -row-mt 1 -pix_fmt yuv420p "docs/demo$suffix.webm"
  ff -i "$tour" -c:v libx264 -crf 26 -preset slow -pix_fmt yuv420p -movflags +faststart "docs/demo$suffix.mp4"
  ff -i "$tour" -filter_complex 'scale=1440:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3' "docs/demo$suffix.gif"
done

ls -l docs/screenshot-*.png docs/demo*
