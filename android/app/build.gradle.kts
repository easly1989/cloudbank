import org.gradle.api.artifacts.component.ModuleComponentIdentifier

plugins { id("com.android.application") }

android {
    namespace = "io.github.easly1989.cloudbank"
    compileSdk = 36
    buildToolsVersion = "36.0.0" // release.sh signs with the same
    defaultConfig {
        applicationId = "io.github.easly1989.cloudbank"
        minSdk = 29
        targetSdk = 36
        // Only a release has numbers (release.sh).
        versionCode = providers.gradleProperty("appVersionCode").getOrElse("1").toInt()
        versionName = providers.gradleProperty("appVersionName").getOrElse("dev")
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
    }
    flavorDimensions += "id"
    productFlavors {
        create("dev") { applicationIdSuffix = ".dev" }
        create("real")
    }
    buildTypes {
        // To measure beside the native app (native/README.md, "Times"). A release, which also logs its times.
        create("measure") {
            initWith(getByName("release"))
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "src/measure/keep.pro")
            signingConfig = signingConfigs.getByName("debug")
        }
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
    it.enable = (it.buildType == "release") == (it.productFlavors.single().second == "real")
}
// Not the dev id, which may have accounts on the phone that measures.
androidComponents.onVariants(androidComponents.selector().withBuildType("measure")) {
    it.applicationId = "io.github.easly1989.cloudbank.today"
}

dependencies {
    implementation("androidx.core:core:1.18.0")
    implementation("androidx.webkit:webkit:1.18.0")
    testImplementation("junit:junit:4.13.2")
}

// What the server's licences file says of the libraries in the app (server/cmd/licences).
tasks.register<Sync>("licencePoms") {
    from(provider {
        val libraries = configurations.getByName("realReleaseRuntimeClasspath").incoming.resolutionResult.allComponents
            .mapNotNull { it.id as? ModuleComponentIdentifier }
        configurations.detachedConfiguration(*libraries.map { dependencies.create("$it@pom") }.toTypedArray())
    })
    into(layout.buildDirectory.dir("licence-poms"))
    duplicatesStrategy = DuplicatesStrategy.FAIL
}
