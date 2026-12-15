package com.intendedjs.intended.run

import com.intendedjs.intended.IntendedCli
import com.intellij.execution.DefaultExecutionResult
import com.intellij.execution.ExecutionException
import com.intellij.execution.ExecutionResult
import com.intellij.execution.executors.DefaultRunExecutor
import com.intellij.execution.process.ProcessTerminatedListener
import com.intellij.execution.runners.ExecutionEnvironment
import com.intellij.execution.testframework.sm.SMTestRunnerConnectionUtil
import com.intellij.execution.testframework.sm.runner.ui.SMTRunnerConsoleView
import com.intellij.javascript.debugger.CommandLineDebugConfigurator
import com.intellij.javascript.nodejs.debug.NodeLocalDebuggableRunProfileStateSync
import com.intellij.javascript.nodejs.execution.NodeTargetRun
import com.intellij.javascript.nodejs.execution.targetRunOptions
import com.intellij.javascript.nodejs.interpreter.NodeJsInterpreterRef
import com.intellij.javascript.nodejs.interpreter.local.NodeJsLocalInterpreter
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Path

/** Runs the CLI with `--reporter teamcity` into the IDE's test tree; with a debug configurator, under the Node debugger. */
class IntendedRunState(
    private val environment: ExecutionEnvironment,
    private val configuration: IntendedRunConfiguration,
    private val options: IntendedRunOptions,
) : NodeLocalDebuggableRunProfileStateSync() {
    override fun executeSync(configurator: CommandLineDebugConfigurator?): ExecutionResult {
        val project = environment.project
        val workingDir = Path.of(options.workingDir)
        val cli = IntendedCli.find(workingDir) ?: throw ExecutionException("Intended not found in $workingDir. Run npm i -D intended.")
        if (!IntendedCli.isSupported(cli.version)) throw ExecutionException("Intended ${cli.version} is too old for this plugin; run npm i -D intended@latest.")
        val interpreter = NodeJsInterpreterRef.create(options.interpreterRef).resolveNotNull(project)

        // No PTY: service messages must arrive as plain lines.
        val run = NodeTargetRun(interpreter, project, configurator, targetRunOptions(false, configuration))
        val args = IntendedCommandLine.args(cli.cli, options, debug = configurator != null)
        with(run.commandLineBuilder) {
            setWorkingDirectory(run.path(workingDir))
            charset = StandardCharsets.UTF_8
            addParameter(run.path(args.first()))
            addParameters(args.drop(1))
            // The editor is never CI: .only works and snapshots may be written.
            addEnvironmentVariable("CI", "")
            addEnvironmentVariable("NO_COLOR", "1")
            addEnvironmentVariable("FORCE_COLOR", "0")
            // Node's folder first on PATH, so tests that start node or npx themselves get the same one.
            (interpreter as? NodeJsLocalInterpreter)?.let { local ->
                val path = listOfNotNull(File(local.interpreterSystemDependentPath).parent, System.getenv("PATH")).joinToString(File.pathSeparator)
                addEnvironmentVariable("PATH", path)
            }
        }
        val handler = run.startProcess()
        ProcessTerminatedListener.attach(handler)

        val executor = environment.executor ?: DefaultRunExecutor.getRunExecutorInstance()
        val properties = IntendedConsoleProperties(configuration, executor, workingDir)
        val console = SMTestRunnerConnectionUtil.createAndAttachConsole("Intended", handler, properties) as SMTRunnerConsoleView
        val rerunFailed = properties.createRerunFailedTestsAction(console).apply { setModelProvider { console.resultsViewer } }
        return DefaultExecutionResult(console, handler).apply { setRestartActions(rerunFailed) }
    }
}
