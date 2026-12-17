package com.orbitssh.mobile.emergency

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.orbitssh.mobile.security.LocalWorkspaceVault
import com.orbitssh.mobile.security.WorkspaceKind
import java.nio.ByteBuffer
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal interface TeamEmergencyDevice {
    val open: Boolean
    fun publicKey(create: Boolean): ByteArray?
    fun sign(bytes: ByteArray): ByteArray
    fun load(): Record?
    fun save(record: Record?)
    fun forget()
    class Record(val projectionKey: ByteArray, val grantJson: String?) : AutoCloseable {
        override fun close() = projectionKey.fill(0)
    }
}
internal class VaultTeamEmergencyDevice(private val workspace: LocalWorkspaceVault.VaultSession) : TeamEmergencyDevice {
    override val open get() = workspace.slot == WorkspaceKind.PRIMARY.ordinal && workspace.isOpen
    private fun keystore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override fun publicKey(create: Boolean): ByteArray? {
        check(open)
        keystore().getCertificate(PROOF)?.let { return it.publicKey.encoded }
        if (!create) return null
        return KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC,"AndroidKeyStore").run {
            initialize(KeyGenParameterSpec.Builder(PROOF,KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).build())
            generateKeyPair().public.encoded
        }
    }
    override fun sign(bytes: ByteArray): ByteArray {
        check(open)
        val key = keystore().getKey(PROOF,null) as? PrivateKey ?: error("Unavailable proof key")
        return Signature.getInstance("SHA256withECDSA").run { initSign(key); update(bytes); sign() }
    }
    override fun load(): TeamEmergencyDevice.Record? {
        check(open)
        val blob = workspace.read(RECORD) ?: return null
        try {
            if (blob.isEmpty()) return null
            require(blob.size in 63..1087 && blob[0] == 1.toByte())
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, checkNotNull(wrapKey(false)), GCMParameterSpec(128,blob,1,12))
            c.updateAAD(AAD)
            val clear = c.doFinal(blob,13,blob.size-13)
            return try {
                require(clear.size in 34..1058)
                val frame = ByteBuffer.wrap(clear)
                val key = ByteArray(32); frame.get(key)
                val n = frame.short.toInt()
                if (n !in 0..1024 || frame.remaining() != n) { key.fill(0); error("Invalid grant frame") }
                TeamEmergencyDevice.Record(key,if (n > 0) String(clear,34,n,Charsets.UTF_8) else null)
            } finally { clear.fill(0) }
        } finally { blob.fill(0) }
    }
    override fun save(record: TeamEmergencyDevice.Record?) {
        check(open)
        if (record == null) { workspace.write(RECORD,ByteArray(0)); return }
        val grant = record.grantJson?.toByteArray() ?: ByteArray(0)
        require(record.projectionKey.size==32 && grant.size<=1024)
        val clear = ByteBuffer.allocate(34+grant.size).put(record.projectionKey).putShort(grant.size.toShort()).put(grant).array()
        try {
            val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE,checkNotNull(wrapKey(true))); c.updateAAD(AAD)
            require(c.iv.size==12)
            val blob = byteArrayOf(1)+c.iv+c.doFinal(clear)
            try { workspace.write(RECORD,blob) } finally { blob.fill(0) }
        } finally { clear.fill(0) }
    }
    override fun forget() {
        save(null)
        keystore().deleteEntry(PROOF)
    }
    private fun wrapKey(create: Boolean): SecretKey? {
        val current = keystore().getKey(WRAP,null)
        if (current != null || !create) return current as? SecretKey
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(WRAP,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true).build())
            generateKey()
        }
    }
    private companion object {
        const val RECORD = "orbit-team-emergency-grant-v1"
        const val PROOF = "com.orbitssh.mobile.team-emergency-proof.v1"
        const val WRAP = "com.orbitssh.mobile.team-emergency-wrap.v1"
        val AAD = "OrbitSSH Android team emergency grant v1".toByteArray()
    }
}
