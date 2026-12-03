#!/bin/sh
# dpkg Post-Invoke hook: remember the packages installed beyond the image's own,
# so the entrypoint can put them back after a recreate.
dir=/home/node/.jarvis
[ -d "$dir" ] || exit 0
apt-mark showmanual | sort | comm -13 /etc/jarvis-apt-baseline - > "$dir/apt-packages.tmp" \
  && mv "$dir/apt-packages.tmp" "$dir/apt-packages" && chown 1000:1000 "$dir/apt-packages"
