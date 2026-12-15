package com.intendedjs.intended.run

import com.intellij.javascript.nodejs.interpreter.NodeJsInterpreterField
import com.intellij.javascript.nodejs.interpreter.NodeJsInterpreterRef
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.openapi.options.SettingsEditor
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.TextFieldWithBrowseButton
import com.intellij.ui.RawCommandLineEditor
import com.intellij.ui.SimpleListCellRenderer
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextArea
import com.intellij.ui.components.JBTextField
import com.intellij.util.ui.FormBuilder
import javax.swing.JComponent

class IntendedSettingsEditor(project: Project) : SettingsEditor<IntendedRunConfiguration>() {
    private val workingDir = TextFieldWithBrowseButton().apply {
        addBrowseFolderListener(project, FileChooserDescriptorFactory.createSingleFolderDescriptor())
    }
    private val interpreter = NodeJsInterpreterField(project, false)
    private val scope = ComboBox(Scope.entries.toTypedArray()).apply {
        // Not toString(): the settings serializer writes enums with it.
        renderer = object : SimpleListCellRenderer<Scope>() {
            override fun customize(list: javax.swing.JList<out Scope>, value: Scope?, index: Int, selected: Boolean, hasFocus: Boolean) {
                text = value?.label.orEmpty()
            }
        }
        addActionListener { syncFields() }
    }
    private val file = JBTextField()
    private val ids = JBTextArea(4, 40)
    private val extraArgs = RawCommandLineEditor()

    override fun resetEditorFrom(configuration: IntendedRunConfiguration) {
        val o = configuration.runOptions
        workingDir.text = o.workingDir
        interpreter.interpreterRef = NodeJsInterpreterRef.create(o.interpreterRef)
        scope.selectedItem = o.scope
        file.text = o.file
        ids.text = o.ids.joinToString("\n")
        extraArgs.text = o.extraArgs
        syncFields()
    }

    /** Only the field the chosen scope reads is editable. */
    private fun syncFields() {
        file.isEnabled = scope.selectedItem == Scope.FILE
        ids.isEnabled = scope.selectedItem == Scope.IDS
    }

    override fun applyEditorTo(configuration: IntendedRunConfiguration) {
        configuration.runOptions = IntendedRunOptions(
            workingDir = workingDir.text.trim(),
            interpreterRef = interpreter.interpreterRef.referenceName,
            scope = scope.selectedItem as Scope,
            file = file.text.trim(),
            ids = ids.text.lines().filter { it.isNotBlank() },
            extraArgs = extraArgs.text,
        )
    }

    override fun createEditor(): JComponent = FormBuilder.createFormBuilder()
        .addLabeledComponent("Project folder:", workingDir)
        .addLabeledComponent("Node interpreter:", interpreter)
        .addLabeledComponent("Run:", scope)
        .addLabeledComponent("Intent file:", file)
        .addLabeledComponent("Intent IDs (one per line):", JBScrollPane(ids))
        .addLabeledComponent("Extra arguments:", extraArgs)
        .panel
}
