// Versions pinned here and in app/build.gradle.kts; the toolchain (JDK 17,
// Gradle 8.11.1, SDK 35) is pinned in toolchain/Dockerfile.
plugins {
    id("com.android.application") version "8.7.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
}
