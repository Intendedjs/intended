package com.intendedjs.intended.gutter

import com.intellij.lang.ecmascript6.psi.ES6ImportDeclaration
import com.intellij.lang.javascript.psi.JSArgumentList
import com.intellij.lang.javascript.psi.JSCallExpression
import com.intellij.lang.javascript.psi.JSFunction
import com.intellij.lang.javascript.psi.JSLiteralExpression
import com.intellij.lang.javascript.psi.JSReferenceExpression
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiFile
import com.intellij.psi.util.PsiTreeUtil
import java.nio.file.Path
import kotlin.io.path.invariantSeparatorsPathString

/** What a gutter marker runs: a whole file, or intents by exact ID. [url] matches the reporter's `locationHint`. */
sealed interface Target {
    data class File(val path: String) : Target

    data class Ids(val ids: List<String>, val url: String) : Target
}

object IntentPsi {
    private enum class Kind { INTENT, FEATURE }

    private val MODIFIERS = setOf("only", "skip", "concurrent", "todo")
    private val INTENT_FILE = Regex("""\.intent\.(ts|mts|cts|js|mjs|cjs)$""")

    /** Cheap check, before any file system work: the file's first leaf, or the name of a called function. */
    fun isCandidate(element: PsiElement): Boolean =
        element.firstChild == null && (PsiTreeUtil.firstChild(element.containingFile) == element || calleeCall(element) != null)

    /**
     * The target for a leaf: the first leaf of an intent file runs the file; the name in `intent(...)`, `intent.only(...)`
     * or `feature(...)` runs that exact ID, built like the runner builds it. Null when any title in the chain is not a
     * plain string literal, since a guessed ID would run the wrong thing.
     */
    fun targetAt(element: PsiElement, root: Path): Target? {
        if (element.firstChild != null) return null
        val file = element.containingFile ?: return null
        val path = file.virtualFile?.toNioPath() ?: return null
        val relative = root.toAbsolutePath().normalize().relativize(path.toAbsolutePath().normalize())
        if (relative.startsWith("..")) return null
        val rel = relative.invariantSeparatorsPathString
        if (PsiTreeUtil.firstChild(file) == element) return if (INTENT_FILE.containsMatchIn(path.fileName.toString())) Target.File(rel) else null
        val call = calleeCall(element) ?: return null
        val imports = imports(file)
        val kind = kindOf(call, imports) ?: return null
        val title = title(call) ?: return null
        val features = enclosingFeatures(call, imports) ?: return null
        val names = (features + title).joinToString(" > ")
        val id = if (kind == Kind.FEATURE) "$rel::$names > " else "$rel::$names"
        return Target.Ids(listOf(id), "intended://$rel:${position(file, element)}")
    }

    /**
     * The target for a run started from any spot in a file: the innermost `intent(...)` or `feature(...)` whose call
     * contains it. A step chain counts as part of its intent: `intent('x').given(...)` is followed down to `intent('x')`.
     */
    fun enclosingTarget(element: PsiElement, root: Path): Target? {
        // A gutter icon's own leaf, including the file's first leaf.
        targetAt(element, root)?.let { return it }
        var node: PsiElement? = element
        while (node != null && node !is PsiFile) {
            var call = node as? JSCallExpression
            while (call != null) {
                val ref = call.methodExpression as? JSReferenceExpression ?: break
                ref.referenceNameElement?.let { leaf -> targetAt(leaf, root)?.let { return it } }
                call = ref.qualifier as? JSCallExpression
            }
            node = node.parent
        }
        return null
    }

    /** The call whose callee name is [leaf]: `intent` in `intent(...)`, `skip` in `intent.skip(...)`. */
    private fun calleeCall(leaf: PsiElement): JSCallExpression? {
        val ref = leaf.parent as? JSReferenceExpression ?: return null
        if (ref.referenceNameElement != leaf) return null
        return (ref.parent as? JSCallExpression)?.takeIf { it.methodExpression == ref }
    }

    /** Local name to exported name, for imports from `intended` only. */
    private fun imports(file: PsiFile): Map<String, String> =
        PsiTreeUtil.findChildrenOfType(file, ES6ImportDeclaration::class.java)
            .filter { it.fromClause?.referenceText?.trim('\'', '"', '`') == "intended" }
            .flatMap { it.importSpecifiers.asList() }
            .mapNotNull { spec -> spec.referenceName?.let { (spec.alias?.name ?: it) to it } }
            .toMap()

    private fun kindOf(call: JSCallExpression, imports: Map<String, String>): Kind? {
        val ref = call.methodExpression as? JSReferenceExpression ?: return null
        val qualifier = ref.qualifier
        if (qualifier == null) {
            return when (imports[ref.referenceName]) {
                "intent" -> Kind.INTENT
                "feature" -> Kind.FEATURE
                else -> null
            }
        }
        val base = qualifier as? JSReferenceExpression ?: return null
        return Kind.INTENT.takeIf { base.qualifier == null && imports[base.referenceName] == "intent" && ref.referenceName in MODIFIERS }
    }

    private fun title(call: JSCallExpression): String? =
        (call.arguments.firstOrNull() as? JSLiteralExpression)?.takeIf { it.isQuotedLiteral }?.stringValue

    /** Titles of the `feature(...)` calls around [call], outermost first; null if one of them has no literal title. */
    private fun enclosingFeatures(call: JSCallExpression, imports: Map<String, String>): List<String>? {
        val titles = ArrayDeque<String>()
        var fn = PsiTreeUtil.getParentOfType(call, JSFunction::class.java)
        while (fn != null) {
            val outer = (fn.parent as? JSArgumentList)?.parent as? JSCallExpression
            if (outer != null && kindOf(outer, imports) == Kind.FEATURE) titles.addFirst(title(outer) ?: return null)
            fn = PsiTreeUtil.getParentOfType(fn, JSFunction::class.java)
        }
        return titles
    }

    /** 1-based `line:column`, as Node's stack frames report the call. */
    private fun position(file: PsiFile, element: PsiElement): String {
        val document = PsiDocumentManager.getInstance(file.project).getDocument(file) ?: return "1:1"
        val offset = element.textRange.startOffset
        val line = document.getLineNumber(offset)
        return "${line + 1}:${offset - document.getLineStartOffset(line) + 1}"
    }
}
