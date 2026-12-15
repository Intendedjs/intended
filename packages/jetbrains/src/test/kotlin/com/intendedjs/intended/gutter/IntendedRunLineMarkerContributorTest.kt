package com.intendedjs.intended.gutter

import com.intellij.psi.PsiElement
import com.intellij.psi.util.PsiTreeUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.testFramework.fixtures.TempDirTestFixture
import com.intellij.testFramework.fixtures.impl.TempDirTestFixtureImpl

class IntendedRunLineMarkerContributorTest : BasePlatformTestCase() {
    override fun createTempDirTestFixture(): TempDirTestFixture = TempDirTestFixtureImpl()

    private val source =
        "import { intent, feature } from 'intended'\n" +
            "function intentLike(x: string) {}\n" +
            "feature('Cart', () => {\n" +
            "  intent('adds', () => {})\n" +
            "  intent.skip('later').then('x', () => {})\n" +
            "})\n" +
            "intent('outside', () => {})\n" +
            "intentLike('nope')\n"

    private fun markedLeaves(): List<String> {
        val contributor = IntendedRunLineMarkerContributor()
        return PsiTreeUtil.collectElements(myFixture.file) { it.firstChild == null }
            .filter { contributor.getInfo(it) != null }
            .map { leaf: PsiElement -> leaf.text }
    }

    fun `test one marker per intent and feature call, plus the file`() {
        myFixture.tempDirFixture.createFile("node_modules/intended/package.json", """{ "version": "0.1.2", "bin": "./src/cli.ts" }""")
        myFixture.configureFromExistingVirtualFile(myFixture.tempDirFixture.createFile("a.intent.ts", source))
        assertEquals(listOf("import", "feature", "intent", "skip", "intent"), markedLeaves())
    }

    fun `test the editor shows each marker once`() {
        myFixture.tempDirFixture.createFile("node_modules/intended/package.json", """{ "version": "0.1.2", "bin": "./src/cli.ts" }""")
        myFixture.configureFromExistingVirtualFile(myFixture.tempDirFixture.createFile("a.intent.ts", source))
        val ours = myFixture.findAllGutters().map { it.tooltipText.orEmpty() }.filter { "Intended" in it }
        assertEquals(5, ours.size)
        ours.forEach { assertEquals(1, Regex("Run with Intended").findAll(it).count()) }
    }

    fun `test no markers outside an Intended project`() {
        myFixture.configureFromExistingVirtualFile(myFixture.tempDirFixture.createFile("a.intent.ts", source))
        assertEmpty(markedLeaves())
    }
}
