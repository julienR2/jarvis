import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Set by scripts/deploy.sh --android: the versionCode is the commit count of
// the last commit that touched android/, so it only grows, and rebuilding the
// same native code gives the same number.
val versionCodeProp = (findProperty("jarvis.versionCode") as String?)?.toInt() ?: 1
val versionNameProp = (findProperty("jarvis.versionName") as String?) ?: "dev"
// keystore.properties in the host's signing directory, made by deploy on first build.
val signingProps = (findProperty("jarvis.signing") as String?)?.let { path ->
    Properties().apply { file(path).inputStream().use { load(it) } }
}

android {
    namespace = "app.jarvis.launcher"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "app.jarvis.launcher"
        minSdk = 26
        targetSdk = 35
        versionCode = versionCodeProp
        versionName = versionNameProp
        manifestPlaceholders["sheetExported"] = "false"
    }

    signingConfigs {
        if (signingProps != null) {
            create("release") {
                storeFile = file(signingProps.getProperty("storeFile"))
                storePassword = signingProps.getProperty("password")
                keyAlias = signingProps.getProperty("alias")
                keyPassword = signingProps.getProperty("password")
                storeType = "PKCS12"
            }
        }
    }

    buildTypes {
        // The sheet can be opened with `am start` on a test build (android/AGENT.md).
        debug {
            manifestPlaceholders["sheetExported"] = "true"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    // No Google dependency metadata blob: the APK is installed by hand.
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }
    packaging {
        resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "DebugProbesKt.bin", "kotlin-tooling-metadata.json")
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    // The real org.json on the JVM: Android's own is a stub in unit tests.
    testImplementation("org.json:json:20240303")
}
