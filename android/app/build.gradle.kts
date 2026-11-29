plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Your live Klei server. Change it here (or set KIN_URL in CI) if the server moves.
val kinUrl = (System.getenv("KIN_URL") ?: "https://163-192-60-5.sslip.io").trimEnd('/')
val buildNumber = (System.getenv("VERSION_CODE") ?: "1").toInt()
val keystorePath: String? = System.getenv("KEYSTORE_FILE")

android {
    namespace = "family.kin.messenger"
    compileSdk = 34

    defaultConfig {
        applicationId = "family.kin.messenger"
        minSdk = 26
        targetSdk = 34
        versionCode = buildNumber
        versionName = "2.0.$buildNumber"
    }

    flavorDimensions += "server"
    productFlavors {
        // The real app, talking to your live server.
        create("live") {
            dimension = "server"
            buildConfigField("String", "KIN_URL", "\"$kinUrl\"")
            resValue("string", "app_name", "Klei")
        }
        // A separate test app ("Klei Local") that talks to a test server on the PC over USB
        // (adb reverse). It installs next to the real app and never touches real accounts.
        create("local") {
            dimension = "server"
            applicationIdSuffix = ".local"
            versionNameSuffix = "-local"
            buildConfigField("String", "KIN_URL", "\"http://localhost:5321\"")
            resValue("string", "app_name", "Klei Local")
        }
    }

    signingConfigs {
        create("release") {
            if (keystorePath != null) {
                storeFile = file(keystorePath)
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = "kin"
                keyPassword = System.getenv("KEYSTORE_PASSWORD")
                storeType = "pkcs12"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (keystorePath != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
