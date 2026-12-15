package com.intendedjs.intended.run

import com.intellij.execution.Executor
import com.intellij.execution.configurations.RunProfileState
import com.intellij.execution.runners.ExecutionEnvironment
import com.intellij.execution.testframework.actions.AbstractRerunFailedTestsAction
import com.intellij.execution.testframework.sm.runner.SMTestProxy
import com.intellij.openapi.ui.ComponentContainer

/**
 * The intent IDs behind failed tests, each once, in tree order. Steps carry their intent's ID as metainfo, so a failed
 * step reruns its whole intent. Skipped, todo and blocked nodes are ignored, not failed, and are left out.
 */
fun failedIntentIds(roots: List<SMTestProxy>): List<String> =
    roots.asSequence()
        .flatMap { it.allTests.asSequence() }
        .filter { it.isLeaf && it.isDefect && !it.isIgnored }
        .mapNotNull { it.metainfo }
        .distinct()
        .toList()

class IntendedRerunFailedTestsAction(container: ComponentContainer, properties: IntendedConsoleProperties) :
    AbstractRerunFailedTestsAction(container) {
    init {
        init(properties)
    }

    override fun getRunProfile(environment: ExecutionEnvironment): MyRunProfile? {
        val configuration = myConsoleProperties.configuration as? IntendedRunConfiguration ?: return null
        val ids = failedIntentIds(getFailedTests(configuration.project).filterIsInstance<SMTestProxy>())
        if (ids.isEmpty()) return null
        val options = configuration.runOptions.copy(scope = Scope.IDS, ids = ids)
        return object : MyRunProfile(configuration) {
            override fun getState(executor: Executor, env: ExecutionEnvironment): RunProfileState = IntendedRunState(env, configuration, options)
        }
    }
}
