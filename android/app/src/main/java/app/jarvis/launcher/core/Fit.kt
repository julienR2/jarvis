package app.jarvis.launcher.core

/**
 * An image of [imageW]×[imageH] shown whole and centred in a [boxW]×[boxH]
 * box: where it sits, and how a point maps between the two. Marks are drawn
 * on screen and kept in the image's own pixels, so they land in the right
 * place on the full-size screenshot.
 */
data class Fit(val boxW: Float, val boxH: Float, val imageW: Float, val imageH: Float) {
    val scale = minOf(boxW / imageW, boxH / imageH)
    val left = (boxW - imageW * scale) / 2
    val top = (boxH - imageH * scale) / 2

    fun toImage(x: Float, y: Float) = Pair((x - left) / scale, (y - top) / scale)
    fun toBox(x: Float, y: Float) = Pair(left + x * scale, top + y * scale)
}
