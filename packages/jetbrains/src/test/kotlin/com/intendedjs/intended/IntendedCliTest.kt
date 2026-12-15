package com.intendedjs.intended

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files
import java.nio.file.Path

class IntendedCliTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private fun installIntended(root: Path, bin: String, version: String = "0.1.2"): Path {
        val pkg = Files.createDirectories(root.resolve("node_modules/intended"))
        Files.writeString(pkg.resolve("package.json"), """{ "name": "intended", "version": "$version", "bin": $bin }""")
        return pkg
    }

    @Test
    fun `finds the CLI from a nested folder when bin is a string`() {
        val root = tmp.root.toPath()
        val pkg = installIntended(root, "\"./dist/cli.js\"")
        val nested = Files.createDirectories(root.resolve("test/unit"))
        assertEquals(CliInfo(pkg.resolve("dist/cli.js").normalize(), "0.1.2"), IntendedCli.find(nested))
    }

    @Test
    fun `reads bin intended when bin is an object`() {
        val root = tmp.root.toPath()
        val pkg = installIntended(root, """{ "intended": "./dist/cli.js" }""", "0.3.0")
        assertEquals(CliInfo(pkg.resolve("dist/cli.js").normalize(), "0.3.0"), IntendedCli.find(root))
    }

    @Test
    fun `root is the folder intended is installed in`() {
        val root = tmp.root.toPath()
        installIntended(root, "\"./dist/cli.js\"")
        val nested = Files.createDirectories(root.resolve("test/unit"))
        assertEquals(root.toAbsolutePath().normalize(), IntendedCli.root(nested))
        assertNull(IntendedCli.root(Files.createTempDirectory("no-intended")))
    }

    @Test
    fun `returns null without an intended package`() {
        assertNull(IntendedCli.find(tmp.root.toPath()))
    }

    @Test
    fun `supports 0_1_2 and newer, not prereleases of 0_1_2`() {
        assertFalse(IntendedCli.isSupported("0.1.1"))
        assertTrue(IntendedCli.isSupported("0.1.2"))
        assertTrue(IntendedCli.isSupported("0.2.0"))
        assertTrue(IntendedCli.isSupported("1.0.0"))
        assertFalse(IntendedCli.isSupported("0.1.2-beta.1"))
        assertTrue(IntendedCli.isSupported("0.1.3-beta.1"))
        assertFalse(IntendedCli.isSupported("not a version"))
    }
}
