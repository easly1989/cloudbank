plugins { id("com.android.application") }

android {
    namespace = "io.github.easly1989.cloudbank"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.easly1989.cloudbank.proto"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "prototype-1"
    }
    // The server is a program, not a library: Android lets an app run one only
    // from the folder it unpacks native libraries into.
    packaging { jniLibs { useLegacyPackaging = true; keepDebugSymbols += "**/libcloudbank.so" } }
}
