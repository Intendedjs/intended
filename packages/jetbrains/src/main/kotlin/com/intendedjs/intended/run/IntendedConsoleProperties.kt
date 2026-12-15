package com.intendedjs.intended.run

import com.intellij.execution.Executor
import com.intellij.execution.testframework.actions.AbstractRerunFailedTestsAction
import com.intellij.execution.testframework.sm.runner.SMTRunnerConsoleProperties
import com.intellij.execution.testframework.sm.runner.SMTestLocator
import com.intellij.execution.ui.ConsoleView
import java.nio.file.Path

class IntendedConsoleProperties(configuration: IntendedRunConfiguration, executor: Executor, private val workingDir: Path) :
    SMTRunnerConsoleProperties(configuration, "Intended", executor) {
    init {
        // The reporter gives every node an explicit nodeId and parentNodeId.
        isIdBasedTestTree = true
    }

    override fun getTestLocator(): SMTestLocator = IntendedTestLocator(workingDir)

    override fun createRerunFailedTestsAction(consoleView: ConsoleView): AbstractRerunFailedTestsAction = IntendedRerunFailedTestsAction(consoleView, this)
}
