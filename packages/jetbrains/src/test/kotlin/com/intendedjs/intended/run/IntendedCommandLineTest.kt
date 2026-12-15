package com.intendedjs.intended.run

import org.junit.Assert.assertEquals
import org.junit.Test
import java.nio.file.Path

class IntendedCommandLineTest {
    private val cli = Path.of("/p/node_modules/intended/dist/cli.js")
    private fun options(scope: Scope, file: String = "", ids: List<String> = emptyList(), extraArgs: String = "") =
        IntendedRunOptions(workingDir = "/p", interpreterRef = "project", scope = scope, file = file, ids = ids, extraArgs = extraArgs)

    private val tail = listOf("--reporter", "teamcity")

    @Test
    fun `scopes have readable labels`() {
        assertEquals(listOf("All intents", "One file", "Intents by ID"), Scope.entries.map { it.label })
    }

    @Test
    fun `all intents`() {
        assertEquals(listOf(cli.toString(), "run") + tail, IntendedCommandLine.args(cli, options(Scope.ALL), debug = false))
    }

    @Test
    fun `one file`() {
        assertEquals(listOf(cli.toString(), "run", "test/a.intent.ts") + tail, IntendedCommandLine.args(cli, options(Scope.FILE, file = "test/a.intent.ts"), debug = false))
    }

    @Test
    fun `ids, each one argument even with spaces and quotes`() {
        val ids = listOf("a.intent.ts::Cart > it's free", "a.intent.ts::Cart > ")
        assertEquals(
            listOf(cli.toString(), "run", "--id", ids[0], "--id", ids[1]) + tail,
            IntendedCommandLine.args(cli, options(Scope.IDS, ids = ids), debug = false),
        )
    }

    @Test
    fun `extra args are split like a shell would`() {
        assertEquals(
            listOf(cli.toString(), "run", "--retries", "2", "--tag", "a b") + tail,
            IntendedCommandLine.args(cli, options(Scope.ALL, extraArgs = "--retries 2 --tag 'a b'"), debug = false),
        )
    }

    @Test
    fun `debug adds --inspect`() {
        assertEquals(listOf(cli.toString(), "run") + tail + "--inspect", IntendedCommandLine.args(cli, options(Scope.ALL), debug = true))
    }
}
