plugins { id("com.android.application") }

// The tests are an app of their own. Tests inside the app would keep it from
// ever being frozen, and killing it would end them.
android {
    namespace = "io.github.easly1989.cloudbank.devicetest"
    compileSdk = 36
    defaultConfig {
        minSdk = 29
        targetSdk = 36
    }
}

androidComponents.beforeVariants { it.enable = it.buildType == "debug" }

dependencies { implementation("androidx.test:runner:1.7.0") }
