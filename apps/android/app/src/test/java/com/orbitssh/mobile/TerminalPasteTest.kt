package com.orbitssh.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TerminalPasteTest {
    @Test fun acceptsBoundedUtf8NotTerminalControlCodes() {
        assertTrue(canPaste("ls /家"))
        assertTrue(canPaste("a".repeat(8192)))
        assertFalse(canPaste("a".repeat(8193)))
        assertFalse(canPaste("界".repeat(3000)))
        assertFalse(canPaste("\u001b[201~"))
        assertFalse(canPaste("\u0000"))
        assertFalse(canPaste("\u007f"))
        assertFalse(canPaste("\u0085"))
    }

    @Test fun requiresConfirmationForNewlinesAndUnicodeLineSeparators() {
        assertFalse(requiresPasteConfirmation("ls /家"))
        for (separator in listOf("\n", "\r", "\r\n", "\u2028", "\u2029")) {
            val text = "pwd${separator}ls"
            assertTrue(canPaste(text))
            assertTrue(requiresPasteConfirmation(text))
        }
    }
}
