package com.intendedjs.intended.run

import com.intellij.execution.Location
import com.intellij.execution.PsiLocation
import com.intellij.execution.testframework.sm.runner.SMTestLocator
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiManager
import com.intellij.psi.search.GlobalSearchScope
import java.nio.file.Path

/** Resolves the reporter's `intended://file:line:column` hints, relative to the run's working directory. */
class IntendedTestLocator(private val baseDir: Path) : SMTestLocator {
    override fun getLocation(protocol: String, path: String, project: Project, scope: GlobalSearchScope): List<Location<*>> {
        if (protocol != PROTOCOL) return emptyList()
        val (file, line, column) = Regex("""^(.*):(\d+):(\d+)$""").matchEntire(path)?.destructured ?: return emptyList()
        val vFile = LocalFileSystem.getInstance().findFileByNioFile(baseDir.resolve(file)) ?: return emptyList()
        val psiFile = PsiManager.getInstance(project).findFile(vFile) ?: return emptyList()
        val document = PsiDocumentManager.getInstance(project).getDocument(psiFile) ?: return emptyList()
        val lineIndex = (line.toInt() - 1).coerceIn(0, maxOf(document.lineCount - 1, 0))
        val offset = (document.getLineStartOffset(lineIndex) + column.toInt() - 1).coerceAtMost(document.getLineEndOffset(lineIndex))
        val element = psiFile.findElementAt(offset) ?: psiFile
        return listOf(PsiLocation.fromPsiElement(element))
    }

    companion object {
        const val PROTOCOL = "intended"
    }
}
