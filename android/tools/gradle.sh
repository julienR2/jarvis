#!/usr/bin/env bash
# Gradle for the launcher, from the host, in the toolchain image — for
# working on android/ (debug builds, unit tests). Releases come from
# `docker compose run --rm deploy --android` only.
#
#   android/tools/gradle.sh testDebugUnitTest assembleDebug
#
# Its caches live in the `android-gradle-dev` volume, apart from the deploy's.
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
docker image inspect jarvis-android-toolchain >/dev/null 2>&1 || docker compose -f "$REPO/docker-compose.yml" build android-toolchain >/dev/null
docker run --rm -v android-gradle-dev:/g alpine chown 1000:1000 /g >/dev/null
exec docker run --rm -u 1000:1000 -v "$REPO/android:/src" -v android-gradle-dev:/g \
  -e GRADLE_USER_HOME=/g -e HOME=/g -e JAVA_HOME=/opt/android/jdk -e ANDROID_HOME=/opt/android/sdk \
  jarvis-android-toolchain /opt/android/gradle/bin/gradle -p /src --no-daemon --console=plain -q "$@"
