package io.github.easly1989.cloudbank.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** The web pages' colours (web/src/app.css, theme.ts). */
internal class Colors(
    val shell: Color, val surface: Color, val border: Color, val rule: Color, val notice: Color,
    val text: Color, val dimmed: Color, val accent: Color, val attention: Color, val positive: Color, val negative: Color,
    val arrival: Color, val onArrival: Color,
)

internal val accentFill = Color(0xff2457d6)
internal val filled @Composable get() = ButtonDefaults.buttonColors(accentFill, Color.White)

private val light = Colors(
    Color(0xfff6f7f9), Color.White, Color(0xffe2e6ec), Color(0xffeef1f5), Color(0xfff3f6fb),
    Color.Black, Color(0xff66707a), Color(0xff1c46ae), Color(0xff9a6100), Color(0xff10704e), Color(0xffa33529),
    Color(0xffeaf0fe), Color(0xff58616b),
)
private val dark = Colors(
    Color(0xff11161d), Color(0xff161c25), Color(0xff232b37), Color(0xff1c232e), Color(0xff1a2331),
    Color(0xffc9c9c9), Color(0xff9a9a9a), Color(0xff7aa2ff), Color(0xffe0a43c), Color(0xff4fc095), Color(0xfff08b7e),
    Color(0xff18243c), Color(0xff9a9a9a),
)

private val LocalColors = staticCompositionLocalOf { light }
internal val colors @Composable get() = LocalColors.current

@Composable
internal fun Theme(content: @Composable () -> Unit) {
    val isDark = isSystemInDarkTheme()
    val c = if (isDark) dark else light
    val scheme = (if (isDark) darkColorScheme() else lightColorScheme()).copy(
        primary = if (isDark) c.accent else accentFill, background = c.shell, onBackground = c.text,
        surface = c.surface, onSurface = c.text, onSurfaceVariant = c.dimmed, outline = c.border,
        secondaryContainer = c.arrival, onSecondaryContainer = c.text,
        surfaceContainer = c.surface, surfaceContainerLow = c.surface, surfaceContainerHigh = c.surface,
    )
    CompositionLocalProvider(LocalColors provides c) {
        MaterialTheme(scheme) { CompositionLocalProvider(LocalContentColor provides c.text, content = content) }
    }
}

/** Tabler's drawings, as on the web pages. */
private fun icon(vararg lines: String) = ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f).apply {
    lines.forEach {
        addPath(addPathNodes(it), stroke = SolidColor(Color.Black), strokeLineWidth = 2f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
    }
}.build()

internal object Icons {
    private const val RING = "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"
    val exchange = icon("M7 10h14l-4 -4", "M17 14h-14l4 4")
    val mail = icon("M3 7a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-10", "M3 7l9 6l9 -6")
    val clock = icon(RING, "M12 7v5l3 3")
    val paperclip = icon("M15 7l-6.5 6.5a1.5 1.5 0 0 0 3 3l6.5 -6.5a3 3 0 0 0 -6 -6l-6.5 6.5a4.5 4.5 0 0 0 9 9l6.5 -6.5")
    val search = icon("M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0", "M21 21l-6 -6")
    val plus = icon("M12 5l0 14", "M5 12l14 0")
    val close = icon("M18 6l-12 12", "M6 6l12 12")
    val down = icon("M6 9l6 6l6 -6")
    val calendar = icon("M4 7a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12", "M16 3v4", "M8 3v4", "M4 11h16")

    /** By the number of the status; none has none. */
    val statuses = listOf(
        null,
        icon(RING, "M9 12l2 2l4 -4"),
        icon("M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6", "M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0", "M8 11v-4a4 4 0 1 1 8 0v4"),
        icon("M10 5a2 2 0 1 1 4 0a7 7 0 0 1 4 6v3a4 4 0 0 0 2 3h-16a4 4 0 0 0 2 -3v-3a7 7 0 0 1 4 -6", "M9 17v1a3 3 0 0 0 6 0v-1"),
        icon(RING, "M5.7 5.7l12.6 12.6"),
    )
}
