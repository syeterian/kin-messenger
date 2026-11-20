plugins {
    id("com.android.application")
}

// The address of your Kin server. Change it here (or set KIN_URL in CI) if the server moves.
val kinUrl = System.getenv("KIN_URL") ?: "https://163-192-60-5.sslip.io"
val kinHost = kinUrl.removePrefix("https://").trimEnd('/')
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
        versionName = "1.0.$buildNumber"
        manifestPlaceholders["kinUrl"] = "$kinUrl/"
        manifestPlaceholders["kinHost"] = kinHost
        resValue("string", "asset_statements",
            """[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"web","site":"$kinUrl"}}]""")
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

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // Trusted Web Activity: runs Kin in Chrome's engine full-screen, with camera, mic,
    // downloads and push notifications working like the website.
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.5.0")
}
