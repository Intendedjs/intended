package com.intendedjs.intended.gutter

import com.intellij.psi.PsiElement
import com.intellij.psi.PsiFile
import com.intellij.psi.util.PsiTreeUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.testFramework.fixtures.TempDirTestFixture
import com.intellij.testFramework.fixtures.impl.TempDirTestFixtureImpl
import java.nio.file.Path

class IntentPsiTest : BasePlatformTestCase() {
    override fun createTempDirTestFixture(): TempDirTestFixture = TempDirTestFixtureImpl()

    private val root get() = Path.of(myFixture.tempDirPath)

    private fun open(path: String, text: String): PsiFile {
        val file = myFixture.tempDirFixture.createFile(path, text)
        myFixture.configureFromExistingVirtualFile(file)
        return myFixture.file
    }

    /** The leaf at the first occurrence of [marker] in the file, e.g. the `intent` of `intent('x'`. */
    private fun PsiFile.leafAt(marker: String, nth: Int = 0): PsiElement {
        var offset = -1
        repeat(nth + 1) { offset = text.indexOf(marker, offset + 1) }
        check(offset >= 0) { "no '$marker' in file" }
        return findElementAt(offset)!!
    }

    private fun ids(element: PsiElement) = IntentPsi.targetAt(element, root)

    fun `test a top-level intent`() {
        val f = open("a.intent.ts", "import { intent } from 'intended'\nintent('adds two', () => {})\n")
        assertEquals(Target.Ids(listOf("a.intent.ts::adds two"), "intended://a.intent.ts:2:1"), ids(f.leafAt("intent('")))
    }

    fun `test intents and features nested in features`() {
        val f = open(
            "a.intent.ts",
            "import { intent, feature } from 'intended'\n" +
                "feature('Cart', () => {\n" +
                "  feature('Discounts', () => {\n" +
                "    intent('ten percent').given('x', () => ({})).then('y', () => {})\n" +
                "  })\n" +
                "})\n",
        )
        assertEquals(Target.Ids(listOf("a.intent.ts::Cart > Discounts > ten percent"), "intended://a.intent.ts:4:5"), ids(f.leafAt("intent('")))
        assertEquals(Target.Ids(listOf("a.intent.ts::Cart > Discounts > "), "intended://a.intent.ts:3:3"), ids(f.leafAt("feature('Discounts")))
        assertEquals(Target.Ids(listOf("a.intent.ts::Cart > "), "intended://a.intent.ts:2:1"), ids(f.leafAt("feature('Cart")))
    }

    fun `test modifiers put the location on the member name`() {
        val f = open("a.intent.ts", "import { intent } from 'intended'\nintent.skip('later', () => {})\nintent.only('now', () => {})\n")
        assertEquals(Target.Ids(listOf("a.intent.ts::later"), "intended://a.intent.ts:2:8"), ids(f.leafAt("skip")))
        assertEquals(Target.Ids(listOf("a.intent.ts::now"), "intended://a.intent.ts:3:8"), ids(f.leafAt("only")))
        assertNull(ids(f.leafAt("intent.skip")))
    }

    fun `test titles keep quotes, pipes, brackets and non-ASCII`() {
        val f = open("a.intent.ts", "import { intent } from 'intended'\nintent(\"it's | [x] été\", () => {})\n")
        assertEquals(listOf("a.intent.ts::it's | [x] été"), (ids(f.leafAt("intent(\"")) as Target.Ids).ids)
    }

    fun `test non-literal titles, each and foreign intent get no target`() {
        val f = open(
            "a.intent.ts",
            "import { intent, feature } from 'intended'\n" +
                "import { intent as other } from 'elsewhere'\n" +
                "const n = 1\n" +
                "intent(`case \${n}`, () => {})\n" +
                "intent.each([{ n: 1 }])('row \$n', () => {})\n" +
                "feature(name(), () => { intent('inside', () => {}) })\n" +
                "other('not ours', () => {})\n",
        )
        assertNull(ids(f.leafAt("intent(`")))
        assertNull(ids(f.leafAt("each")))
        assertNull(ids(f.leafAt("intent.each")))
        assertNull(ids(f.leafAt("intent('inside")))
        assertNull(ids(f.leafAt("other('")))
    }

    fun `test an aliased import`() {
        val f = open("a.intent.ts", "import { intent as it } from 'intended'\nit('aliased', () => {})\n")
        assertEquals(listOf("a.intent.ts::aliased"), (ids(f.leafAt("it('")) as Target.Ids).ids)
    }

    fun `test a file in a subfolder uses its path from the root`() {
        val f = open("test/sub/a.intent.ts", "import { intent } from 'intended'\nintent('deep', () => {})\n")
        assertEquals(listOf("test/sub/a.intent.ts::deep"), (ids(f.leafAt("intent('")) as Target.Ids).ids)
    }

    fun `test the first leaf of an intent file targets the file`() {
        val f = open("test/a.intent.ts", "import { intent } from 'intended'\nintent('x', () => {})\n")
        assertEquals(Target.File("test/a.intent.ts"), ids(PsiTreeUtil.firstChild(f)))
    }

    fun `test a spot inside an intent or feature runs the innermost one that contains it`() {
        val f = open(
            "a.intent.ts",
            "import { intent, feature } from 'intended'\n" +
                "feature('Cart', () => {\n" +
                "  intent('adds').given('a cart', () => ({ n: 1 })).then('it has one', () => {})\n" +
                "  const helper = 1\n" +
                "})\n" +
                "intent('outside', () => {\n" +
                "  const inBody = 2\n" +
                "})\n" +
                "function later() { return 3 }\n",
        )
        fun at(marker: String) = (IntentPsi.enclosingTarget(f.leafAt(marker), root) as? Target.Ids)?.ids
        assertEquals(listOf("a.intent.ts::Cart > adds"), at("it has one"))
        assertEquals(listOf("a.intent.ts::Cart > adds"), at("a cart"))
        assertEquals(listOf("a.intent.ts::Cart > "), at("helper"))
        assertEquals(listOf("a.intent.ts::outside"), at("inBody"))
        assertNull(at("later"))
        assertNull(at("return 3"))
        assertEquals(Target.File("a.intent.ts"), IntentPsi.enclosingTarget(PsiTreeUtil.firstChild(f), root))
    }

    fun `test a plain file has no file target`() {
        val f = open("src/a.ts", "import { intent } from 'intended'\n")
        assertNull(ids(PsiTreeUtil.firstChild(f)))
    }
}
