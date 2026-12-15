package com.intendedjs.intended.run

import com.intellij.testFramework.fixtures.BasePlatformTestCase
import org.jdom.Element

class IntendedRunConfigurationTest : BasePlatformTestCase() {
    private fun newConfiguration() =
        IntendedConfigurationType.instance().configurationFactories[0].createTemplateConfiguration(project) as IntendedRunConfiguration

    fun `test saved settings survive a round trip, with the scope stored by name`() {
        val saved = newConfiguration().apply {
            runOptions = runOptions.copy(workingDir = "/p", scope = Scope.IDS, ids = listOf("a.intent.ts::x"), extraArgs = "--seed 1")
        }
        val xml = Element("configuration").also(saved::writeExternal)
        val text = com.intellij.openapi.util.JDOMUtil.write(xml)
        assertTrue(text, text.contains("\"IDS\""))
        val loaded = newConfiguration().apply { readExternal(xml) }
        assertEquals(saved.runOptions, loaded.runOptions)
    }
}
