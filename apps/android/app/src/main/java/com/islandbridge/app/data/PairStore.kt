package com.islandbridge.app.data

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.net.TlsPinning
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface KeyValueStorage {
    fun getString(key: String): String?
    fun putString(key: String, value: String?)
    fun getFloat(key: String, default: Float): Float
    fun putFloat(key: String, value: Float)
    fun getInt(key: String, default: Int): Int
    fun putInt(key: String, value: Int)
    fun getBoolean(key: String, default: Boolean): Boolean
    fun putBoolean(key: String, value: Boolean)
    fun remove(key: String)
}

interface SecretCipher {
    fun encrypt(plaintext: String): String
    fun decrypt(encoded: String): String
}

class SharedPreferencesStorage(private val prefs: SharedPreferences) : KeyValueStorage {
    override fun getString(key: String): String? = prefs.getString(key, null)

    override fun putString(key: String, value: String?) {
        prefs.edit().apply {
            if (value == null) remove(key) else putString(key, value)
        }.apply()
    }

    override fun getFloat(key: String, default: Float): Float = prefs.getFloat(key, default)

    override fun putFloat(key: String, value: Float) {
        prefs.edit().putFloat(key, value).apply()
    }

    override fun getInt(key: String, default: Int): Int = prefs.getInt(key, default)

    override fun putInt(key: String, value: Int) {
        prefs.edit().putInt(key, value).apply()
    }

    override fun getBoolean(key: String, default: Boolean): Boolean = prefs.getBoolean(key, default)

    override fun putBoolean(key: String, value: Boolean) {
        prefs.edit().putBoolean(key, value).apply()
    }

    override fun remove(key: String) {
        prefs.edit().remove(key).apply()
    }
}

class AndroidKeystoreCipher(
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
) : SecretCipher {

    override fun encrypt(plaintext: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val packed = ByteArray(1 + iv.size + ciphertext.size)
        packed[0] = iv.size.toByte()
        System.arraycopy(iv, 0, packed, 1, iv.size)
        System.arraycopy(ciphertext, 0, packed, 1 + iv.size, ciphertext.size)
        return Base64.encodeToString(packed, Base64.NO_WRAP)
    }

    override fun decrypt(encoded: String): String {
        val packed = Base64.decode(encoded, Base64.NO_WRAP)
        require(packed.size > 1) { "Encrypted payload is too short" }
        val ivLength = packed[0].toInt() and 0xFF
        require(ivLength in 12..16 && packed.size > 1 + ivLength) { "Invalid IV length in payload" }
        val iv = packed.copyOfRange(1, 1 + ivLength)
        val ciphertext = packed.copyOfRange(1 + ivLength, packed.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
        val plaintext = cipher.doFinal(ciphertext)
        return String(plaintext, Charsets.UTF_8)
    }

    private fun getOrCreateKey(): SecretKey = synchronized(keyLock) {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(keyAlias, null) as? SecretKey
        if (existing != null) {
            return existing
        }
        val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        keyGen.init(spec)
        return keyGen.generateKey()
    }

    companion object {
        const val DEFAULT_KEY_ALIAS = "islandbridge_pair_token_key"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_TAG_BITS = 128
        private val keyLock = Any()
    }
}

data class PairingRecord(
    val deviceId: String,
    val token: String,
    val assignedEdge: DeviceEdge,
    val laptopName: String,
    val port: Int,
    val hostCandidates: List<String>,
    val certFingerprintSha256: String,
)

@Serializable
private data class PairingMetadataDto(
    val deviceId: String,
    val assignedEdge: DeviceEdge,
    val laptopName: String,
    val port: Int,
    val hostCandidates: List<String>,
    val certFingerprintSha256: String,
)

class PairStore(
    private val storage: KeyValueStorage,
    private val cipher: SecretCipher,
) {
    private val lock = Any()

    constructor(context: Context) : this(
        storage = SharedPreferencesStorage(
            context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
        ),
        cipher = AndroidKeystoreCipher(),
    )

    var edgeBandFraction: Float
        get() = clampFraction(storage.getFloat(KEY_EDGE_BAND_FRACTION, DEFAULT_EDGE_BAND_FRACTION))
        set(value) {
            storage.putFloat(KEY_EDGE_BAND_FRACTION, clampFraction(value))
        }

    var edgeBandHeightDp: Int
        get() = storage.getInt(KEY_EDGE_BAND_HEIGHT_DP, DEFAULT_EDGE_BAND_HEIGHT_DP)
            .coerceIn(MIN_EDGE_BAND_HEIGHT_DP, MAX_EDGE_BAND_HEIGHT_DP)
        set(value) {
            storage.putInt(
                KEY_EDGE_BAND_HEIGHT_DP,
                value.coerceIn(MIN_EDGE_BAND_HEIGHT_DP, MAX_EDGE_BAND_HEIGHT_DP),
            )
        }

    var batteryExemptionPrompted: Boolean
        get() = storage.getBoolean(KEY_BATTERY_EXEMPTION_PROMPTED, false)
        set(value) {
            storage.putBoolean(KEY_BATTERY_EXEMPTION_PROMPTED, value)
        }

    fun savePairing(record: PairingRecord) {
        val normalizedFp = TlsPinning.normalizeFingerprint(record.certFingerprintSha256)
        val cleanHosts = record.hostCandidates.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val metadata = PairingMetadataDto(
            deviceId = record.deviceId,
            assignedEdge = record.assignedEdge,
            laptopName = record.laptopName,
            port = record.port,
            hostCandidates = cleanHosts,
            certFingerprintSha256 = normalizedFp,
        )
        val encodedMeta = json.encodeToString(metadata)
        synchronized(lock) {
            storage.putString(KEY_TOKEN_ENC, cipher.encrypt(record.token))
            storage.putString(KEY_PAIRING_META, encodedMeta)
        }
    }

    fun getPairing(): PairingRecord? = synchronized(lock) {
        val rawMeta = storage.getString(KEY_PAIRING_META) ?: return null
        val encToken = storage.getString(KEY_TOKEN_ENC) ?: return null
        return try {
            val meta = json.decodeFromString<PairingMetadataDto>(rawMeta)
            val token = cipher.decrypt(encToken)
            PairingRecord(
                deviceId = meta.deviceId,
                token = token,
                assignedEdge = meta.assignedEdge,
                laptopName = meta.laptopName,
                port = meta.port,
                hostCandidates = meta.hostCandidates,
                certFingerprintSha256 = TlsPinning.normalizeFingerprint(meta.certFingerprintSha256),
            )
        } catch (_: Exception) {
            null
        }
    }

    fun getAssignedEdge(): DeviceEdge? = synchronized(lock) {
        val rawMeta = storage.getString(KEY_PAIRING_META) ?: return null
        if (storage.getString(KEY_TOKEN_ENC) == null) return null
        return try {
            json.decodeFromString<PairingMetadataDto>(rawMeta).assignedEdge
        } catch (_: Exception) {
            null
        }
    }

    fun updateAssignedEdge(edge: DeviceEdge) = synchronized(lock) {
        val rawMeta = storage.getString(KEY_PAIRING_META) ?: return
        val meta = try {
            json.decodeFromString<PairingMetadataDto>(rawMeta)
        } catch (_: Exception) {
            return
        }
        storage.putString(KEY_PAIRING_META, json.encodeToString(meta.copy(assignedEdge = edge)))
    }

    fun recordSuccessfulHost(host: String) {
        val cleanHost = host.trim()
        if (cleanHost.isEmpty()) return
        synchronized(lock) {
            val rawMeta = storage.getString(KEY_PAIRING_META) ?: return
            val meta = try {
                json.decodeFromString<PairingMetadataDto>(rawMeta)
            } catch (_: Exception) {
                return
            }
            val promoted = buildList {
                add(cleanHost)
                for (existing in meta.hostCandidates) {
                    val trimmed = existing.trim()
                    if (trimmed.isNotEmpty() && trimmed != cleanHost) {
                        add(trimmed)
                    }
                }
            }
            storage.putString(KEY_PAIRING_META, json.encodeToString(meta.copy(hostCandidates = promoted)))
        }
    }

    fun clear() = synchronized(lock) {
        storage.remove(KEY_PAIRING_META)
        storage.remove(KEY_TOKEN_ENC)
    }

    private fun clampFraction(value: Float): Float =
        if (value.isNaN()) DEFAULT_EDGE_BAND_FRACTION else value.coerceIn(0f, 1f)

    companion object {
        const val PREFS_NAME = "islandbridge_prefs"
        const val DEFAULT_EDGE_BAND_FRACTION = 0.30f
        const val DEFAULT_EDGE_BAND_HEIGHT_DP = 160
        const val MIN_EDGE_BAND_HEIGHT_DP = 48
        const val MAX_EDGE_BAND_HEIGHT_DP = 200

        private const val KEY_PAIRING_META = "pairing_meta"
        private const val KEY_TOKEN_ENC = "pairing_token_enc"
        private const val KEY_EDGE_BAND_FRACTION = "edge_band_fraction"
        private const val KEY_EDGE_BAND_HEIGHT_DP = "edge_band_height_dp"
        private const val KEY_BATTERY_EXEMPTION_PROMPTED = "battery_exemption_prompted"

        private val json = Json { ignoreUnknownKeys = true }
    }
}
