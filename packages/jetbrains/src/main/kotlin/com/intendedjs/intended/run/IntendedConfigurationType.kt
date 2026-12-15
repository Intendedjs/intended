package com.intendedjs.intended.run

import com.intendedjs.intended.IntendedIcons
import com.intellij.execution.configurations.ConfigurationFactory
import com.intellij.execution.configurations.ConfigurationTypeBase
import com.intellij.execution.configurations.ConfigurationTypeUtil
import com.intellij.execution.configurations.RunConfiguration
import com.intellij.openapi.components.BaseState
import com.intellij.openapi.project.Project

class IntendedConfigurationType : ConfigurationTypeBase(ID, "Intended", "Run Intended tests", IntendedIcons.Intended) {
    init {
        addFactory(IntendedConfigurationFactory(this))
    }

    companion object {
        const val ID = "IntendedRunConfiguration"

        fun instance(): IntendedConfigurationType = ConfigurationTypeUtil.findConfigurationType(IntendedConfigurationType::class.java)
    }
}

class IntendedConfigurationFactory(type: IntendedConfigurationType) : ConfigurationFactory(type) {
    override fun getId(): String = IntendedConfigurationType.ID

    override fun createTemplateConfiguration(project: Project): RunConfiguration = IntendedRunConfiguration(project, this, "Intended")

    override fun getOptionsClass(): Class<out BaseState> = IntendedRunConfigurationOptions::class.java
}
