pluginManagement {
    repositories {
        google()
        // Mirror of Maven Central, asked first: Maven Central answers CI runners with 429.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        // Mirror of Maven Central, asked first: Maven Central answers CI runners with 429.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
    }
}

rootProject.name = "Hauswart"
include(":shared")
include(":androidApp")
