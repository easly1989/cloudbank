import org.jetbrains.kotlin.gradle.dsl.KotlinVersion

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Today's app. What starts, watches and stops the server is compiled from there, not copied.
val today = file("../../android/app/src/main")

android {
    namespace = "io.github.easly1989.cloudbank" // of today's sources, which use its R
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    defaultConfig {
        // Not today's app id: the two are installed side by side and measured.
        applicationId = "io.github.easly1989.cloudbank.proof"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "proof"
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
    }
    sourceSets.getByName("main") {
        kotlin.directories += "$today/java"
        res.directories += "$today/res"
        jniLibs.directories += "$today/jniLibs" // android/build-server.sh puts the server there
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.getByName("debug") // it is only for measuring
        }
    }
    packaging { jniLibs { useLegacyPackaging = true; keepDebugSymbols += "**/libcloudbank.so" } } // as in android/
}

kotlin {
    jvmToolchain(21)
    compilerOptions { languageVersion = KotlinVersion.KOTLIN_2_4 } // 2.5 refuses a return in today's Backup.kt
}

dependencies {
    implementation(project(":ui"))
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("org.jetbrains.compose.ui:ui:1.13.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    // For today's sources.
    implementation("androidx.core:core:1.18.0")
    implementation("androidx.webkit:webkit:1.18.0")
    testImplementation("junit:junit:4.13.2")
}
