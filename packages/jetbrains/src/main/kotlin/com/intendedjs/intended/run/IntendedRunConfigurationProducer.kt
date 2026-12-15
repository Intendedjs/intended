package com.intendedjs.intended.run

import com.intendedjs.intended.IntendedCli
import com.intendedjs.intended.gutter.IntentPsi
import com.intendedjs.intended.gutter.Target
import com.intellij.execution.actions.ConfigurationContext
import com.intellij.execution.actions.LazyRunConfigurationProducer
import com.intellij.execution.configurations.ConfigurationFactory
import com.intellij.openapi.util.Ref
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiFile
import com.intellij.psi.util.PsiTreeUtil
import java.nio.file.Path

class IntendedRunConfigurationProducer : LazyRunConfigurationProducer<IntendedRunConfiguration>() {
    override fun getConfigurationFactory(): ConfigurationFactory = IntendedConfigurationType.instance().configurationFactories[0]

    /** The target for the element a run was started from: a marker's leaf, an intent file, or a spot inside an intent. */
    private fun targetFor(context: ConfigurationContext): Pair<Path, Target>? {
        val element: PsiElement = context.psiLocation ?: return null
        val file = element.containingFile ?: return null
        val root = file.virtualFile?.parent?.toNioPath()?.let(IntendedCli::root) ?: return null
        if (element is PsiFile) return PsiTreeUtil.firstChild(file)?.let { IntentPsi.targetAt(it, root) }?.let { root to it }
        // Walk up from the clicked leaf to the nearest intent or feature call that has a target.
        var leaf: PsiElement? = PsiTreeUtil.getDeepestFirst(element)
        while (leaf != null && leaf != file) {
            IntentPsi.targetAt(leaf, root)?.let { return root to it }
            leaf = PsiTreeUtil.prevLeaf(leaf)
        }
        return null
    }

    override fun setupConfigurationFromContext(configuration: IntendedRunConfiguration, context: ConfigurationContext, sourceElement: Ref<PsiElement>): Boolean {
        val (root, target) = targetFor(context) ?: return false
        val base = configuration.runOptions.copy(workingDir = root.toString())
        configuration.runOptions = when (target) {
            is Target.File -> base.copy(scope = Scope.FILE, file = target.path, ids = emptyList())
            is Target.Ids -> base.copy(scope = Scope.IDS, file = "", ids = target.ids)
        }
        configuration.name = when (target) {
            is Target.File -> target.path.substringAfterLast('/')
            is Target.Ids -> target.ids.single().substringAfter("::").removeSuffix(" > ")
        }
        return true
    }

    override fun isConfigurationFromContext(configuration: IntendedRunConfiguration, context: ConfigurationContext): Boolean {
        val (root, target) = targetFor(context) ?: return false
        val o = configuration.runOptions
        if (Path.of(o.workingDir) != root) return false
        return when (target) {
            is Target.File -> o.scope == Scope.FILE && o.file == target.path
            is Target.Ids -> o.scope == Scope.IDS && o.ids == target.ids
        }
    }
}
