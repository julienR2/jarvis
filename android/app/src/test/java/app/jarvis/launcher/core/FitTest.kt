package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Test

class FitTest {
    @Test fun `a tall screenshot in a wide box is centred and scaled to the height`() {
        val f = Fit(boxW = 1000f, boxH = 1200f, imageW = 1080f, imageH = 2400f)
        assertEquals(0.5f, f.scale, 0.0001f)
        assertEquals(230f, f.left, 0.01f)
        assertEquals(0f, f.top, 0.01f)
        assertEquals(Pair(540f, 1200f), f.toImage(500f, 600f))
        assertEquals(Pair(500f, 600f), f.toBox(540f, 1200f))
    }
}
