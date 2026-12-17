package com.orbitssh.mobile.ssh

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SftpFileNameTest {
    @Test
    fun acceptsNormalAndUtf8Components() {
        listOf("report.txt", ".env", "备份", "a".repeat(255), "测".repeat(85))
            .forEach { assertTrue(it, isSafeSftpComponent(it)) }
    }

    @Test
    fun rejectsTraversalControlAndOversizeComponents() {
        listOf("", " ", ".", "..", "../host", "a/b", "a\\b", "a\nb", "a".repeat(256),
            "测".repeat(86), "\uD800")
            .forEach { assertFalse(it, isSafeSftpComponent(it)) }
    }
}
