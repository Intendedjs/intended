package com.intendedjs.intended.run

import com.intendedjs.intended.IntendedCli
import com.intellij.execution.DefaultExecutionResult
import com.intellij.execution.ExecutionException
import com.intellij.execution.ExecutionResult
import com.intellij.execution.Executor
import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.configurations.RunProfileState
import com.intellij.execution.process.KillableColoredProcessHandler
import com.intellij.execution.process.ProcessTerminatedListener
import com.intellij.execution.runners.ExecutionEnvironment
import com.intellij.execution.runners.ProgramRunner
import com.intellij.execution.testframework.sm.SMTestRunnerConnectionUtil
import com.intellij.execution.testframework.sm.runner.ui.SMTRunnerConsoleView
import com.intellij.javascript.nodejs.interpreter.NodeJsInterpreterRef
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Path

class IntendedRunState(
    private val environment: ExecutionEnvironment,
    private val configuration: IntendedRunConfiguration,
    private val options: IntendedRunOptions,
) : RunProfileState {
    override fun execute(executor: Executor, runner: ProgramRunner<*>): ExecutionResult {
        val workingDir = Path.of(options.workingDir)
        val handler = KillableColoredProcessHandler(commandLine(workingDir))
        ProcessTerminatedListener.attach(handler)
        val properties = IntendedConsoleProperties(configuration, executor, workingDir)
        val console = SMTestRunnerConnectionUtil.createAndAttachConsole("Intended", handler, properties) as SMTRunnerConsoleView
        val rerunFailed = properties.createRerunFailedTestsAction(console).apply { setModelProvider { console.resultsViewer } }
        return DefaultExecutionResult(console, handler).apply { setRestartActions(rerunFailed) }
    }

    private fun commandLine(workingDir: Path): GeneralCommandLine {
        val cli = IntendedCli.find(workingDir) ?: throw ExecutionException("Intended not found in $workingDir. Run npm i -D intended.")
        if (!IntendedCli.isSupported(cli.version)) throw ExecutionException("Intended ${cli.version} is too old for this plugin; run npm i -D intended@latest.")
        val node = NodeJsInterpreterRef.create(options.interpreterRef).resolveAsLocal(environment.project).interpreterSystemDependentPath
        // The editor is never CI: .only works and snapshots may be written. Node's folder goes first on PATH, so tests
        // that start node or npx themselves get the same one.
        val path = listOfNotNull(File(node).parent, System.getenv("PATH")).joinToString(File.pathSeparator)
        return GeneralCommandLine(listOf(node) + IntendedCommandLine.args(cli.cli, options, debug = false))
            .withWorkingDirectory(workingDir)
            .withCharset(StandardCharsets.UTF_8)
            .withEnvironment(mapOf("CI" to "", "NO_COLOR" to "1", "FORCE_COLOR" to "0", "PATH" to path))
    }
}
