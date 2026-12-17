package com.orbitssh.mobile

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.max
import kotlin.math.min

class MidnightContrastTest {
    @Test
    fun textRolesRemainReadableOnDarkSurfaces() {
        val backgrounds = listOf(OrbitMidnight.Stage, OrbitMidnight.Panel, OrbitMidnight.Control)
        val textRoles = listOf(OrbitMidnight.Text, OrbitMidnight.Secondary)
        backgrounds.forEach { back -> textRoles.forEach { text -> assertReadable(text, back) } }
    }

    @Test
    fun primaryActionKeepsReadableDarkTextOnBlue() {
        assertReadable(OrbitMidnight.OnBlue, OrbitMidnight.Blue)
    }

    private fun assertReadable(text: Color, background: Color) {
        val a = text.luminance()
        val b = background.luminance()
        val contrast = (max(a, b) + 0.05f) / (min(a, b) + 0.05f)
        assertTrue("Expected at least 4.5:1 contrast for text $text on $background, got $contrast", contrast >= 4.5f)
    }
}
