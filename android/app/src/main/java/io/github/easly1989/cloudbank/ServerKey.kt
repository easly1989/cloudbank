package io.github.easly1989.cloudbank

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val STORE = "AndroidKeyStore"
private const val ALIAS = "server-key"
private const val IV_BYTES = 12

/**
 * The key that the server encrypts saved credentials with. It is made once, and
 * its file can be read only with a key that never leaves this phone. A file from
 * another phone gives a new key: those credentials have to be typed again. Any
 * other error is thrown, because a new key would lose them for nothing.
 */
internal fun serverKey(folder: File): String {
    val file = File(folder, "server-key")
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    val saved = KeyStore.getInstance(STORE).apply { load(null) }.getKey(ALIAS, null) as SecretKey?
    if (saved != null && file.exists()) {
        val bytes = file.readBytes()
        cipher.init(Cipher.DECRYPT_MODE, saved, GCMParameterSpec(128, bytes, 0, IV_BYTES))
        try {
            return String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
        } catch (_: AEADBadTagException) {
        }
    }
    val key = Base64.getEncoder().encodeToString(ByteArray(32).also(SecureRandom()::nextBytes))
    cipher.init(Cipher.ENCRYPT_MODE, saved ?: newWrappingKey())
    val whole = File(folder, "server-key.new")
    whole.writeBytes(cipher.iv + cipher.doFinal(key.toByteArray()))
    if (!whole.renameTo(file)) throw IOException("cannot save the server's key")
    return key
}

private fun newWrappingKey(): SecretKey =
    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
        init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        generateKey()
    }
