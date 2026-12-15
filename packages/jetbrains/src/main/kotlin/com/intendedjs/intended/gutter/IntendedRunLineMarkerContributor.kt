package com.intendedjs.intended.gutter

import com.intendedjs.intended.IntendedCli
import com.intellij.execution.lineMarker.ExecutorAction
import com.intellij.execution.lineMarker.RunLineMarkerContributor
import com.intellij.icons.AllIcons
import com.intellij.psi.PsiElement

class IntendedRunLineMarkerContributor : RunLineMarkerContributor() {
    override fun getInfo(element: PsiElement): Info? {
        if (!IntentPsi.isCandidate(element)) return null
        val dir = element.containingFile?.virtualFile?.parent?.toNioPath() ?: return null
        val root = IntendedCli.root(dir) ?: return null
        val icon = when (val target = IntentPsi.targetAt(element, root) ?: return null) {
            is Target.Ids -> getTestStateIcon(target.url, element.project, false)
            is Target.File -> AllIcons.RunConfigurations.TestState.Run_run
        }
        return Info(icon, ExecutorAction.getActions(0)) { "Run with Intended" }
    }
}
