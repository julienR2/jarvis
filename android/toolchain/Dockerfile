# The Jarvis Launcher's build toolchain: a JDK, the Android SDK and Gradle,
# pinned and checksummed, in /opt/android.
#
# It is not run as a build container. The deploy tool (scripts/deploy.sh) runs
# in its own container without Docker, so it cannot start this one; instead
# this image's only job is to copy /opt/android into the `android-toolchain`
# volume, which the deploy service mounts read-only:
#
#   docker compose build android-toolchain && docker compose run --rm android-toolchain
#
# Run that once, and again whenever this file changes (deploy --android says
# so: it compares this Dockerfile with the copy installed next to the tools).
# Like the deploy's node_modules volumes, nothing the agent can write is ever
# on the path of what deploy --android executes.
#
# x86_64 only: Google publishes aapt2 and the build tools for linux-x86_64.
FROM debian:bookworm-slim AS fetch

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip \
    && rm -rf /var/lib/apt/lists/*

ARG JDK_URL=https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_x64_linux_hotspot_17.0.21.1_2.tar.gz
ARG JDK_SHA256=0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4
ARG CMDLINE_URL=https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
ARG CMDLINE_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258
ARG GRADLE_URL=https://services.gradle.org/distributions/gradle-8.11.1-bin.zip
ARG GRADLE_SHA256=f397b287023acdba1e9f6fc5ea72d22dd63669d59ed4a289a29b1a76eee151c6

WORKDIR /tmp/dl
RUN curl -fsSL -o jdk.tgz "$JDK_URL" && echo "$JDK_SHA256  jdk.tgz" | sha256sum -c - \
    && mkdir -p /opt/android/jdk && tar -xzf jdk.tgz -C /opt/android/jdk --strip-components=1 \
    && curl -fsSL -o cmdline.zip "$CMDLINE_URL" && echo "$CMDLINE_SHA256  cmdline.zip" | sha256sum -c - \
    && mkdir -p /opt/android/sdk/cmdline-tools && unzip -q cmdline.zip -d /opt/android/sdk/cmdline-tools \
    && mv /opt/android/sdk/cmdline-tools/cmdline-tools /opt/android/sdk/cmdline-tools/latest \
    && curl -fsSL -o gradle.zip "$GRADLE_URL" && echo "$GRADLE_SHA256  gradle.zip" | sha256sum -c - \
    && unzip -q gradle.zip -d /opt/android && mv /opt/android/gradle-* /opt/android/gradle \
    && rm -rf /tmp/dl

# What android/app/build.gradle.kts compiles against.
ENV JAVA_HOME=/opt/android/jdk ANDROID_HOME=/opt/android/sdk
RUN yes | /opt/android/sdk/cmdline-tools/latest/bin/sdkmanager --licenses >/dev/null \
    && /opt/android/sdk/cmdline-tools/latest/bin/sdkmanager --install \
       "platforms;android-35" "build-tools;35.0.0" "platform-tools" >/dev/null

FROM debian:bookworm-slim
COPY --from=fetch /opt/android /opt/android
# deploy --android compares this copy with the repo's to tell when the volume is stale.
COPY Dockerfile /opt/android/Dockerfile
CMD ["sh", "-c", "find /out -mindepth 1 -delete && cp -a /opt/android/. /out/ && echo 'android toolchain installed into the android-toolchain volume'"]
