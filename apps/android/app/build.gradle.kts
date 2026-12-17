import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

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
val emergencyProductionOrigin = "https://orbitssh.com"
val emergencyStagingOrigin = providers.gradleProperty("orbitEmergencyStagingOrigin").orNull
val emergencyStaging = emergencyStagingOrigin != null
if (emergencyStagingOrigin != null) {
    val label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    val domain = "(?:$label[.])+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])"
    require(emergencyStagingOrigin.length <= 261 &&
        Regex("https://$domain").matches(emergencyStagingOrigin) &&
        emergencyStagingOrigin !in setOf(emergencyProductionOrigin, "https://www.orbitssh.com")) {
        "Staging must use an approved, distinct canonical HTTPS DNS origin (no path, port or user information)"
    }
    require(emergencyCloudEnabled) { "Staging requires -PorbitEmergencyCloud=true" }
    require(runCatching {
        val bytes = Base64.getUrlDecoder().decode(emergencyTeamIssuerSpki)
        val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(bytes)) as ECPublicKey
        val expected = AlgorithmParameters.getInstance("EC").apply {
            init(ECGenParameterSpec("secp256r1"))
        }.getParameterSpec(ECParameterSpec::class.java)
        Base64.getUrlEncoder().withoutPadding().encodeToString(key.encoded) == emergencyTeamIssuerSpki &&
            key.params.curve == expected.curve && key.params.generator == expected.generator &&
            key.params.order == expected.order && key.params.cofactor == expected.cofactor
    }.getOrDefault(false)) { "Staging requires its own canonical P-256 team issuer public SPKI" }
}
val emergencyOrigin = emergencyStagingOrigin ?: emergencyProductionOrigin
val applicationLabel = if (emergencyStaging) "OrbitSSH Staging" else "OrbitSSH"

android {
    namespace = "com.orbitssh.mobile"
    compileSdk = 35
    defaultConfig {
        applicationId = if (emergencyStaging) "com.orbitssh.mobile.staging" else "com.orbitssh.mobile"
        manifestPlaceholders["orbitApplicationLabel"] = applicationLabel
        buildConfigField("String", "ORBIT_APPLICATION_LABEL", "\"$applicationLabel\"")
        buildConfigField("String", "EMERGENCY_CLOUD_ORIGIN", "\"$emergencyOrigin\"")
        buildConfigField("boolean", "EMERGENCY_STAGING", emergencyStaging.toString())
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
