package com.intendedjs.intended

import com.google.gson.JsonParser
import java.nio.file.Files
import java.nio.file.Path

/** The `intended` package's CLI script and version. */
data class CliInfo(val cli: Path, val version: String)

object IntendedCli {
    /** The oldest `intended` with `--reporter teamcity`. */
    private val MINIMUM = listOf(0, 1, 2)

    /** Finds `node_modules/intended` from [root] upwards, the way Node resolves a package, and reads its `bin`. */
    fun find(root: Path): CliInfo? {
        var dir: Path? = root.toAbsolutePath().normalize()
        while (dir != null) {
            val pkg = dir.resolve("node_modules/intended/package.json")
            if (Files.isRegularFile(pkg)) return read(pkg)
            dir = dir.parent
        }
        return null
    }

    private fun read(pkg: Path): CliInfo? = runCatching {
        val json = JsonParser.parseString(Files.readString(pkg)).asJsonObject
        val bin = json.get("bin") ?: return null
        val script = if (bin.isJsonPrimitive) bin.asString else bin.asJsonObject.get("intended")?.asString ?: return null
        CliInfo(pkg.parent.resolve(script).normalize(), json.get("version")?.asString ?: "")
    }.getOrNull()

    /** Whether [version] is at least 0.1.2. A prerelease of 0.1.2 is older than 0.1.2 itself. */
    fun isSupported(version: String): Boolean {
        val m = Regex("""^(\d+)\.(\d+)\.(\d+)(-.+)?$""").matchEntire(version) ?: return false
        val parts = m.groupValues.subList(1, 4).map { it.toInt() }
        val cmp = parts.zip(MINIMUM).map { (a, b) -> a.compareTo(b) }.firstOrNull { it != 0 } ?: 0
        return cmp > 0 || (cmp == 0 && m.groupValues[4].isEmpty())
    }
}
