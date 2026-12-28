plugins { id("com.android.application") }

android {
    namespace = "io.github.easly1989.cloudbank"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.easly1989.cloudbank"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "dev"
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
    }
    flavorDimensions += "id"
    productFlavors {
        create("dev") { applicationIdSuffix = ".dev" }
        create("real")
    }
    // The server is a program, not a library: Android lets an app run one only
    // from the folder that it unpacks native libraries into.
    packaging { jniLibs { useLegacyPackaging = true; keepDebugSymbols += "**/libcloudbank.so" } }
    lint {
        warningsAsErrors = true
        // These follow what others publish: Dependabot does that here.
        disable += listOf("AndroidGradlePluginVersion", "GradleDependency", "NewerVersionAvailable", "OldTargetApi")
        // The icon has no one-colour drawing yet.
        disable += "MonochromeLauncherIcon"
    }
}

// The real id signed with a debug key would have to be uninstalled, accounts
// included, before the real app: it is built only as an unsigned release.
androidComponents.beforeVariants {
    it.enable = (it.buildType == "debug") == (it.productFlavors.single().second == "dev")
}

dependencies {
    implementation("androidx.core:core:1.18.0")
    implementation("androidx.webkit:webkit:1.18.0")
    testImplementation("junit:junit:4.13.2")
}
