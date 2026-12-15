package com.intendedjs.intended.run

import com.intellij.openapi.editor.Document
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.search.GlobalSearchScope
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.testFramework.fixtures.TempDirTestFixture
import com.intellij.testFramework.fixtures.impl.TempDirTestFixtureImpl
import java.nio.file.Path

class IntendedTestLocatorTest : BasePlatformTestCase() {
    // Real files on disk: the locator resolves paths against the run configuration's working directory.
    override fun createTempDirTestFixture(): TempDirTestFixture = TempDirTestFixtureImpl()

    private fun locator() = IntendedTestLocator(Path.of(myFixture.tempDirPath))

    fun `test resolves file, line and column to an element on that line`() {
        val file = myFixture.tempDirFixture.createFile("src/a.intent.ts", "import { intent } from 'intended'\n\nintent('adds', () => {})\n")
        val locations = locator().getLocation("intended", "src/a.intent.ts:3:1", project, GlobalSearchScope.allScope(project))
        assertEquals(1, locations.size)
        val element = locations[0].psiElement
        assertEquals(file, element.containingFile.virtualFile)
        val document: Document = PsiDocumentManager.getInstance(project).getDocument(element.containingFile)!!
        assertEquals(2, document.getLineNumber(element.textOffset))
        assertEquals("intent", element.text)
    }

    fun `test a missing file has no location`() {
        assertEmpty(locator().getLocation("intended", "nope.intent.ts:1:1", project, GlobalSearchScope.allScope(project)))
    }

    fun `test another protocol has no location`() {
        myFixture.tempDirFixture.createFile("a.intent.ts", "x\n")
        assertEmpty(locator().getLocation("file", "a.intent.ts:1:1", project, GlobalSearchScope.allScope(project)))
    }
}
