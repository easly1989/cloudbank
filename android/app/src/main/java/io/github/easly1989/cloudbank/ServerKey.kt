package io.github.easly1989.cloudbank

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val STORE = "AndroidKeyStore"
private const val ALIAS = "server-key"
private const val CIPHER = "AES/GCM/NoPadding"
private const val IV_BYTES = 12
private const val TAG_BYTES = 16

/**
 * The key that the server encrypts saved credentials with. It is made once, and
 * its file can be read only with a key that never leaves this phone. When the
 * file cannot be read, and still cannot after [check] has shown that the Keystore
 * works, nothing will ever read it: it is put aside for a new key, and those
 * credentials have to be typed again. While the Keystore fails, so does this, and
 * it changes nothing: Android's errors do not tell a lost key from a busy Keystore.
 */
internal fun serverKey(
    folder: File,
    load: () -> SecretKey? = ::wrappingKey,
    create: () -> SecretKey = { newWrappingKey(ALIAS) },
    check: () -> Unit = ::checkKeystore,
): String {
    val file = File(folder, "server-key")
    if (file.exists()) {
        val bytes = file.readBytes()
        open(bytes, load)?.let { return it }
        check()
        open(bytes, load)?.let { return it }
    }
    val key = Base64.getEncoder().encodeToString(ByteArray(32).also(SecureRandom()::nextBytes))
    val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, create()) }
    val whole = File(folder, "server-key.new")
    FileOutputStream(whole).use {
        it.write(cipher.iv + cipher.doFinal(key.toByteArray()))
        it.fd.sync()
    }
    if (file.exists()) {
        Files.move(file.toPath(), unreadable(folder).toPath(), StandardCopyOption.REPLACE_EXISTING)
    }
    Files.move(whole.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
    return key
}

/** The key's old file, if a new key took its place: saved credentials have to be typed again. */
internal fun unreadable(folder: File) = File(folder, "server-key.unreadable")

/** Returns null when it fails, for whatever reason. */
private fun open(bytes: ByteArray, load: () -> SecretKey?): String? = try {
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, load()!!, GCMParameterSpec(TAG_BYTES * 8, bytes, 0, IV_BYTES))
    String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
} catch (_: Exception) {
    null
}

private fun keystore() = KeyStore.getInstance(STORE).apply { load(null) }

private fun wrappingKey() = keystore().getKey(ALIAS, null) as SecretKey?

/** Throws unless the Keystore can make a key, use it and delete it. */
private fun checkKeystore() {
    val alias = "$ALIAS-check"
    try {
        Cipher.getInstance(CIPHER).run {
            init(Cipher.ENCRYPT_MODE, newWrappingKey(alias))
            doFinal(ByteArray(1))
        }
    } finally {
        runCatching { keystore().deleteEntry(alias) } // or the next check replaces it
    }
}

/** Deletes an older key with this alias first, even if it then fails. */
private fun newWrappingKey(alias: String): SecretKey =
    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
        init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        generateKey()
    }
