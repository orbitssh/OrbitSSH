plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
val emergencyCloudEnabled = providers.gradleProperty("orbitEmergencyCloud").orNull == "true"
val emergencyTeamIssuerSpki = providers.gradleProperty("orbitEmergencyTeamIssuerSpki").orNull.orEmpty()
require(emergencyTeamIssuerSpki.isEmpty() || emergencyTeamIssuerSpki.matches(Regex("[A-Za-z0-9_-]{100,200}"))) {
    "Invalid Orbit Cloud team issuer public SPKI encoding"
}
android {
    namespace = "com.orbitssh.mobile"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.orbitssh.mobile"
        minSdk = 26
        targetSdk = 35
        buildConfigField("boolean", "EMERGENCY_CLOUD_ENABLED", emergencyCloudEnabled.toString())
        buildConfigField("String", "EMERGENCY_TEAM_ISSUER_SPKI", "\"$emergencyTeamIssuerSpki\"")
        versionCode = 3
        versionName = "0.1.2-dev"
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
kotlin { jvmToolchain(17) }
dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.05.01"))
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("org.connectbot.sshlib:sshlib:0.6.15")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}
