import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType
import org.jetbrains.intellij.platform.gradle.TestFrameworkType

plugins {
    id("org.jetbrains.kotlin.jvm") version "2.5.0"
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "com.intendedjs"
version = "0.1.0"

kotlin {
    jvmToolchain(21)
}

repositories {
    mavenCentral()
    intellijPlatform {
        defaultRepositories()
    }
}

dependencies {
    intellijPlatform {
        intellijIdeaUltimate("2024.3")
        bundledPlugin("JavaScript")
        bundledPlugin("NodeJS")
        testFramework(TestFrameworkType.Platform)
    }
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.opentest4j:opentest4j:1.3.0")
}

intellijPlatform {
    // The oldest supported release and the current one, in the IDEs users run Intended in.
    pluginVerification {
        ides {
            create(IntelliJPlatformType.WebStorm, "2024.3")
            create(IntelliJPlatformType.WebStorm, "2026.3.1")
            create(IntelliJPlatformType.IntellijIdeaUltimate, "2026.3.1")
        }
    }
    // Kotlin with no GUI forms: nothing to instrument, and the task still uses Gradle's deprecated Ant API.
    instrumentCode = false
    pluginConfiguration {
        ideaVersion {
            sinceBuild = "243"
        }
    }
    // ./gradlew publishPlugin uploads a new version; the token comes from plugins.jetbrains.com › My Tokens.
    publishing {
        token = providers.environmentVariable("JETBRAINS_MARKETPLACE_TOKEN")
    }
}

// A sandbox WebStorm on the current release, for checking the plugin by eye: ./gradlew runWebStorm -PsandboxProject=/path
intellijPlatformTesting {
    runIde {
        register("runWebStorm") {
            type = IntelliJPlatformType.WebStorm
            version = "2026.3.1"
            task {
                providers.gradleProperty("sandboxProject").orNull?.let { args(it) }
            }
        }
    }
}
