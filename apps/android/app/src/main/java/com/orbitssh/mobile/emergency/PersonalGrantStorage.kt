package com.orbitssh.mobile.emergency

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.orbitssh.mobile.security.LocalWorkspaceVault
import com.orbitssh.mobile.security.WorkspaceKind
import java.nio.ByteBuffer
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal interface PersonalGrantStorage {
    val isOpen: Boolean
    fun load(): PersonalScopedGrant?
    fun save(grant: PersonalScopedGrant?)
}

internal class VaultPersonalGrantStorage(private val workspace: LocalWorkspaceVault.VaultSession) : PersonalGrantStorage {
    override val isOpen get() = workspace.slot == WorkspaceKind.PRIMARY.ordinal && workspace.isOpen

    override fun load(): PersonalScopedGrant? {
        check(isOpen)
        val encoded = workspace.read(RECORD) ?: return null
        try {
            if (encoded.isEmpty()) return null
            require(encoded.size == 1 + IV_BYTES + GRANT_BYTES + 16 && encoded[0] == 1.toByte())
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, checkNotNull(key(false)),
                GCMParameterSpec(128, encoded.copyOfRange(1, 1 + IV_BYTES)))
            cipher.updateAAD(AAD)
            val plaintext = cipher.doFinal(encoded, 1 + IV_BYTES, encoded.size - 1 - IV_BYTES)
            return try {
                require(plaintext.size == GRANT_BYTES)
                val expiry = ByteBuffer.wrap(plaintext).long
                val token = String(plaintext, Long.SIZE_BYTES, TOKEN_BYTES, Charsets.US_ASCII)
                require(canonicalPersonalCode(token, "oper1_") && expiry > 0)
                PersonalScopedGrant(token, expiry)
            } finally { plaintext.fill(0) }
        } finally { encoded.fill(0) }
    }

    override fun save(grant: PersonalScopedGrant?) {
        check(isOpen)
        if (grant == null) {
            workspace.write(RECORD, ByteArray(0))
            return
        }
        require(canonicalPersonalCode(grant.token, "oper1_") && grant.expiresAtMs > 0)
        val token = grant.token.toByteArray(Charsets.US_ASCII)
        val plaintext = ByteBuffer.allocate(GRANT_BYTES).putLong(grant.expiresAtMs).put(token).array()
        token.fill(0)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, checkNotNull(key(true)))
            cipher.updateAAD(AAD)
            val iv = cipher.iv
            require(iv.size == IV_BYTES)
            val encrypted = byteArrayOf(1) + iv + cipher.doFinal(plaintext)
            try { workspace.write(RECORD, encrypted) } finally { encrypted.fill(0) }
        } finally { plaintext.fill(0) }
    }

    private fun key(create: Boolean): SecretKey? {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(KEY_ALIAS, null)
        if (existing != null || !create) return existing as? SecretKey
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setRandomizedEncryptionRequired(true).build())
            generateKey()
        }
    }

    private companion object {
        const val RECORD = "orbit-cloud-personal-grant-v1"
        const val KEY_ALIAS = "com.orbitssh.mobile.primary-emergency-read.v1"
        const val IV_BYTES = 12
        const val TOKEN_BYTES = 49
        const val GRANT_BYTES = Long.SIZE_BYTES + TOKEN_BYTES
        val AAD = "OrbitSSH Android primary personal read grant v1".toByteArray(Charsets.UTF_8)
    }
}
