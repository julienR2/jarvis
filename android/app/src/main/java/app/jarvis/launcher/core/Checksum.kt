package app.jarvis.launcher.core

import java.io.InputStream
import java.security.MessageDigest

object Checksum {
    /** Lowercase hex SHA-256 of everything in [input]. */
    fun sha256Hex(input: InputStream): String {
        val md = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            md.update(buf, 0, n)
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    /** A download is only installed when it is the file the instance described (no checksum given: trusted as is). */
    fun matches(expected: String?, actual: String) = expected == null || expected.equals(actual, ignoreCase = true)
}
