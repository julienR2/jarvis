#!/bin/sh
# Runs as root, once per container start. Puts back what the agent installed
# with apt before this container was recreated (see the Dockerfile), in the
# background so the sandbox is usable at once, then idles: the work arrives as
# `docker exec` from the sandbox manager.
mkdir -p /home/node/.jarvis /tmp/.exec && chown 1000:1000 /home/node /home/node/.jarvis && chmod 1777 /tmp/.exec
list=/home/node/.jarvis/apt-packages
if [ -s "$list" ]; then
  (
    missing=$(grep -vxF -f /etc/jarvis-apt-baseline "$list" | while read -r p; do dpkg -s "$p" >/dev/null 2>&1 || echo "$p"; done)
    if [ -n "$missing" ]; then
      echo "replaying: $missing"
      apt-get update -qq && apt-get install -y -qq --no-install-recommends $missing
    fi
  ) > /var/log/jarvis-apt-replay.log 2>&1 &
fi
exec sleep infinity
