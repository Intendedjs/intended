package com.intendedjs.intended

import com.google.gson.JsonParser
import java.nio.file.Files
import java.nio.file.Path

/** The `intended` package's CLI script and version. */
data class CliInfo(val cli: Path, val version: String)

object IntendedCli {
    /** The oldest `intended` with `--reporter teamcity`. */
    private val MINIMUM = listOf(0, 1, 2)

    /** Finds `node_modules/intended` from [start] upwards, the way Node resolves a package, and reads its `bin`. */
    fun find(start: Path): CliInfo? = root(start)?.let { read(it.resolve(PACKAGE_JSON)) }

    /** The folder `intended` is installed in: the project root, which intent IDs are relative to. */
    fun root(start: Path): Path? {
        var dir: Path? = start.toAbsolutePath().normalize()
        while (dir != null) {
            if (Files.isRegularFile(dir.resolve(PACKAGE_JSON))) return dir
            dir = dir.parent
        }
        return null
    }

    private const val PACKAGE_JSON = "node_modules/intended/package.json"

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
