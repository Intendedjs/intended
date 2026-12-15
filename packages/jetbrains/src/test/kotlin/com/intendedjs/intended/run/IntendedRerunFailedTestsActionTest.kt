package com.intendedjs.intended.run

import com.intellij.execution.testframework.sm.runner.SMTestProxy
import com.intellij.testFramework.fixtures.BasePlatformTestCase

class IntendedRerunFailedTestsActionTest : BasePlatformTestCase() {
    private fun step(intent: String, index: Int) = SMTestProxy("step $index", false, null, intent, false)

    fun `test collects each failed intent once, in tree order, and skips ignored ones`() {
        val root = SMTestProxy("root", true, null)
        val a = SMTestProxy("A", true, null, "f::A", false)
        val b = SMTestProxy("B", true, null, "f::B", false)
        val c = SMTestProxy("C", true, null, "f::C", false)
        val d = SMTestProxy("D", true, null, "f::D", false)
        listOf(a, b, c, d).forEach(root::addChild)
        a.addChild(step("f::A", 0).apply { setTestFailed("boom", null, false) })
        a.addChild(step("f::A", 1).apply { setTestFailed("boom again", null, false) })
        b.addChild(step("f::B", 0).apply { setStarted(); setFinished() })
        c.addChild(SMTestProxy("(intent)", false, null, "f::C", false).apply { setTestFailed("timeout", null, false) })
        d.addChild(step("f::D", 0).apply { setTestIgnored("skipped", null) })
        assertEquals(listOf("f::A", "f::C"), failedIntentIds(listOf(root)))
    }
}
