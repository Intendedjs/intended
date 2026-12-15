package com.intendedjs.intended.run

import com.intellij.util.execution.ParametersListUtil
import java.nio.file.Path

enum class Scope(val label: String) { ALL("All intents"), FILE("One file"), IDS("Intents by ID") }

/** What one run of the CLI needs, independent of how the run configuration stores it. */
data class IntendedRunOptions(
    val workingDir: String,
    val interpreterRef: String,
    val scope: Scope,
    val file: String,
    val ids: List<String>,
    val extraArgs: String,
)

object IntendedCommandLine {
    /** Arguments after the Node executable: the CLI script, `run`, the selection, extra args (shell-style quotes, single or double) and the reporter. */
    fun args(cli: Path, options: IntendedRunOptions, debug: Boolean): List<String> {
        val selection = when (options.scope) {
            Scope.ALL -> emptyList()
            Scope.FILE -> listOf(options.file)
            Scope.IDS -> options.ids.flatMap { listOf("--id", it) }
        }
        // `--inspect` makes the run serial with timeouts off, so a breakpoint never times out.
        return listOf(cli.toString(), "run") + selection + ParametersListUtil.parse(options.extraArgs, false, true) +
            listOf("--reporter", "teamcity") + (if (debug) listOf("--inspect") else emptyList())
    }
}
