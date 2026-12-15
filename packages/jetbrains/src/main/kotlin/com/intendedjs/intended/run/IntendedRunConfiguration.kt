package com.intendedjs.intended.run

import com.intendedjs.intended.IntendedCli
import com.intellij.execution.Executor
import com.intellij.execution.configurations.ConfigurationFactory
import com.intellij.execution.configurations.LocatableConfigurationBase
import com.intellij.execution.configurations.LocatableRunConfigurationOptions
import com.intellij.execution.configurations.RunConfiguration
import com.intellij.execution.configurations.RunProfileState
import com.intellij.execution.configurations.RuntimeConfigurationError
import com.intellij.execution.runners.ExecutionEnvironment
import com.intellij.javascript.nodejs.debug.NodeDebugRunConfiguration
import com.intellij.javascript.nodejs.interpreter.NodeJsInterpreter
import com.intellij.javascript.nodejs.interpreter.NodeJsInterpreterRef
import com.intellij.openapi.options.SettingsEditor
import com.intellij.openapi.project.Project
import java.nio.file.Files
import java.nio.file.Path

class IntendedRunConfigurationOptions : LocatableRunConfigurationOptions() {
    var workingDir by string("")
    var interpreterRef by string("project")
    var scope by enum(Scope.ALL)
    var file by string("")
    var ids by list<String>()
    var extraArgs by string("")
}

class IntendedRunConfiguration(project: Project, factory: ConfigurationFactory, name: String) :
    LocatableConfigurationBase<IntendedRunConfigurationOptions>(project, factory, name), NodeDebugRunConfiguration {

    public override fun getOptions(): IntendedRunConfigurationOptions = super.getOptions() as IntendedRunConfigurationOptions

    var runOptions: IntendedRunOptions
        get() = with(options) { IntendedRunOptions(workingDir ?: "", interpreterRef ?: "project", scope, file ?: "", ids.toList(), extraArgs ?: "") }
        set(value) = with(options) {
            workingDir = value.workingDir
            interpreterRef = value.interpreterRef
            scope = value.scope
            file = value.file
            ids = value.ids.toMutableList()
            extraArgs = value.extraArgs
        }

    // The Node.js plugin's debug runner takes configurations that name their interpreter.
    override val interpreter: NodeJsInterpreter?
        get() = NodeJsInterpreterRef.create(runOptions.interpreterRef).resolve(project)

    override fun getConfigurationEditor(): SettingsEditor<out RunConfiguration> = IntendedSettingsEditor(project)

    override fun checkConfiguration() {
        val o = runOptions
        val dir = o.workingDir.takeIf { it.isNotBlank() }?.let { Path.of(it) }
        if (dir == null || !Files.isDirectory(dir)) throw RuntimeConfigurationError("Choose the project folder that has intended installed.")
        val cli = IntendedCli.find(dir) ?: throw RuntimeConfigurationError("intended is not installed in $dir. Run npm i -D intended.")
        if (!IntendedCli.isSupported(cli.version)) throw RuntimeConfigurationError("intended ${cli.version} is too old for this plugin. Run npm i -D intended@latest.")
        if (o.scope == Scope.FILE && o.file.isBlank()) throw RuntimeConfigurationError("Choose an intent file.")
        if (o.scope == Scope.IDS && o.ids.isEmpty()) throw RuntimeConfigurationError("Add at least one intent ID.")
    }

    override fun getState(executor: Executor, environment: ExecutionEnvironment): RunProfileState = IntendedRunState(environment, this, runOptions)
}
