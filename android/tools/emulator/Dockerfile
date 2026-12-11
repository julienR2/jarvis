# An Android 15 emulator (x86_64, KVM) on top of the launcher's toolchain
# image, to try the launcher without a phone. Host only (needs /dev/kvm and
# Docker), never in the deploy: see android/tools/emulator.sh.
FROM jarvis-android-toolchain
RUN apt-get update && apt-get install -y --no-install-recommends libpulse0 libgl1 libnss3 libxcomposite1 libxcursor1 libxi6 libxtst6 libasound2 libxdamage1 libxrandr2 libxkbfile1 libdbus-1-3 libx11-xcb1 libxcb-cursor0 ca-certificates socat && rm -rf /var/lib/apt/lists/*
ENV JAVA_HOME=/opt/android/jdk ANDROID_HOME=/opt/android/sdk
RUN /opt/android/sdk/cmdline-tools/latest/bin/sdkmanager --install "emulator" "system-images;android-35;google_apis;x86_64" >/dev/null \
 && echo no | /opt/android/sdk/cmdline-tools/latest/bin/avdmanager create avd -n t -k "system-images;android-35;google_apis;x86_64" -d pixel_6
