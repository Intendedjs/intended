package com.intendedjs.intended.run

import com.intellij.execution.executors.DefaultRunExecutor
import com.intellij.execution.process.ProcessOutputTypes
import com.intellij.execution.testframework.sm.runner.GeneralIdBasedToSMTRunnerEventsConvertor
import com.intellij.execution.testframework.sm.runner.OutputToGeneralTestEventsConverter
import com.intellij.execution.testframework.sm.runner.SMTestProxy
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.PlatformTestUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import java.nio.file.Files
import java.nio.file.Path

/** Real `--reporter teamcity` output (the CLI's golden file) through the IDE's own parser and tree builder. */
class ReporterTreeTest : BasePlatformTestCase() {
    private fun treeFromGolden(): SMTestProxy.SMRootTestProxy {
        val golden = Path.of("../intended/test/golden/teamcity.txt")
        val configuration = IntendedConfigurationType.instance().configurationFactories[0].createTemplateConfiguration(project) as IntendedRunConfiguration
        val properties = IntendedConsoleProperties(configuration, DefaultRunExecutor.getRunExecutorInstance(), Path.of("."))
        val root = SMTestProxy.SMRootTestProxy()
        val processor = GeneralIdBasedToSMTRunnerEventsConvertor(project, root, "Intended")
        val converter = OutputToGeneralTestEventsConverter("Intended", properties)
        converter.setProcessor(processor)
        converter.onStartTesting()
        processor.onStartTesting()
        // The golden file normalizes durations to N; the IDE parses them as numbers.
        for (line in Files.readAllLines(golden)) converter.process(line.replace("duration='N'", "duration='1'") + "\n", ProcessOutputTypes.STDOUT)
        converter.flushBufferOnProcessTermination(1)
        converter.finishTesting()
        PlatformTestUtil.dispatchAllEventsInIdeEventQueue()
        Disposer.dispose(converter)
        Disposer.dispose(processor)
        return root
    }

    private fun SMTestProxy.child(name: String): SMTestProxy = children.single { it.name == name }

    fun `test builds file, feature, intent and step nodes`() {
        val file = treeFromGolden().child("account.intent.ts")
        assertEquals(
            listOf("withdrawing cash", "depositing cash", "Statements", "adding 1 and 2", "adding 2 and 2", "closing an account", "interest accrues monthly"),
            file.children.map { it.name },
        )
        assertEquals(listOf("a statement lists the balance"), file.child("Statements").children.map { it.name })
        val withdrawing = file.child("withdrawing cash")
        assertEquals("intended://account.intent.ts:15:1", withdrawing.locationUrl)
        assertEquals("account.intent.ts::withdrawing cash", withdrawing.metainfo)
        assertEquals(
            listOf("given an account with \$100", "when the user withdraws \$30", "then the balance is \$70", "and a receipt is issued"),
            withdrawing.children.map { it.name },
        )
        assertTrue(withdrawing.children.last().isDefect)
        assertTrue(file.child("closing an account").child("(intent)").isIgnored)
    }

    fun `test rerun failed picks the failing intent`() {
        assertEquals(listOf("account.intent.ts::withdrawing cash"), failedIntentIds(listOf(treeFromGolden())))
    }
}
