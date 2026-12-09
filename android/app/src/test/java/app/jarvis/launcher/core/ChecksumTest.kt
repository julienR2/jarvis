package app.jarvis.launcher.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChecksumTest {
    @Test fun `sha256 of a stream`() {
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            Checksum.sha256Hex("abc".byteInputStream()),
        )
    }

    @Test fun `a download matches what was announced`() {
        assertTrue(Checksum.matches("BA78", "ba78"))
        assertTrue(Checksum.matches(null, "anything"))
        assertFalse(Checksum.matches("ba78", "0000"))
    }
}
