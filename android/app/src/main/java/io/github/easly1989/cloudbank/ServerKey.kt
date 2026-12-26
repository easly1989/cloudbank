package io.github.easly1989.cloudbank

import android.os.Build
import android.security.KeyStoreException
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.SecureRandom
import java.security.UnrecoverableKeyException
import java.util.Base64
import javax.crypto.AEADBadTagException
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
 * its file can be read only with a key that never leaves this phone. A file that
 * nothing can read any more, such as one from another phone, is put aside for a
 * new key: those credentials have to be typed again. Any other error is thrown,
 * because it may pass, and a new key would lose them for nothing.
 */
internal fun serverKey(
    folder: File,
    load: () -> SecretKey? = ::wrappingKey,
    create: () -> SecretKey = ::newWrappingKey,
): String {
    val file = File(folder, "server-key")
    if (file.exists()) {
        read(file, load)?.let { return it }
        Files.move(file.toPath(), unreadable(folder).toPath(), StandardCopyOption.REPLACE_EXISTING)
    }
    val key = Base64.getEncoder().encodeToString(ByteArray(32).also(SecureRandom()::nextBytes))
    val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, create()) }
    val whole = File(folder, "server-key.new")
    FileOutputStream(whole).use {
        it.write(cipher.iv + cipher.doFinal(key.toByteArray()))
        it.fd.sync()
    }
    Files.move(whole.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
    return key
}

/** The key's old file, if a new key took its place: saved credentials have to be typed again. */
internal fun unreadable(folder: File) = File(folder, "server-key.unreadable")

/** Returns null when nothing will ever read this file again. */
private fun read(file: File, load: () -> SecretKey?): String? = try {
    val bytes = file.readBytes()
    val wrapping = load()
    if (wrapping == null || bytes.size < IV_BYTES + TAG_BYTES) null
    else Cipher.getInstance(CIPHER).run {
        init(Cipher.DECRYPT_MODE, wrapping, GCMParameterSpec(TAG_BYTES * 8, bytes, 0, IV_BYTES))
        String(doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
    }
} catch (e: GeneralSecurityException) {
    if (lasts(e)) null else throw e
}

private fun lasts(e: GeneralSecurityException): Boolean {
    val cause = e.cause
    return when {
        e is AEADBadTagException || e is KeyPermanentlyInvalidatedException -> true
        // Android throws this one for a busy Keystore too, and then gives the cause.
        e is UnrecoverableKeyException && cause == null -> true
        else -> Build.VERSION.SDK_INT >= 33 && cause is KeyStoreException &&
            cause.numericErrorCode == KeyStoreException.ERROR_KEY_CORRUPTED
    }
}

private fun wrappingKey() = KeyStore.getInstance(STORE).apply { load(null) }.getKey(ALIAS, null) as SecretKey?

/** Takes the place of an older one. */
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
