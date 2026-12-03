# The agent's own machine. The Claude CLI runs here (the engine spawns it
# through the sandbox manager), and so does everything it does with Bash.
#
# Unlike the engine, nothing in here is precious: no secrets (the LLM key is
# added by the engine's gateway, connector credentials by the backend's proxy),
# no database, no Jarvis source. So the agent gets what a person gets on their
# own computer — sudo, apt, pip, npm — and the isolation is the container's
# edge instead: gVisor, resource limits, and only the mounts it needs.
FROM node:25-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl wget git jq unzip zip xz-utils bzip2 file less procps \
      python3 python3-pip python3-venv sudo openssh-client \
    && rm -rf /var/lib/apt/lists/*

# Same uid/gid as the host user, so files it writes in the workspace are the
# person's. Passwordless sudo: installing what a task needs is the point.
ARG UID=1000
ARG GID=1000
RUN groupmod -g ${GID} node && usermod -u ${UID} -g ${GID} node \
    && echo 'node ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/node && chmod 440 /etc/sudoers.d/node

# What the agent installs with apt is lost when the container is recreated (an
# image update, a compose change). So every dpkg run records the packages it
# asked for beyond this image's own, in its home, and the entrypoint replays
# that list on the next start.
RUN apt-mark showmanual | sort > /etc/jarvis-apt-baseline
COPY apt-record.sh /usr/local/sbin/jarvis-apt-record
COPY entrypoint.sh /usr/local/sbin/jarvis-sandbox-entrypoint
RUN chmod 755 /usr/local/sbin/jarvis-apt-record /usr/local/sbin/jarvis-sandbox-entrypoint \
    && echo 'DPkg::Post-Invoke { "/usr/local/sbin/jarvis-apt-record || true"; };' > /etc/apt/apt.conf.d/99jarvis-record

# pip and npm install for the user, into the persistent home. PEP 668's guard
# is for a system someone else manages; this one is the agent's.
ENV PIP_BREAK_SYSTEM_PACKAGES=1 \
    NPM_CONFIG_PREFIX=/home/node/.local \
    PATH=/home/node/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

ENTRYPOINT ["/usr/local/sbin/jarvis-sandbox-entrypoint"]
