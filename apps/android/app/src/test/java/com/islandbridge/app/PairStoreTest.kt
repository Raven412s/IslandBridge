package com.islandbridge.app

import com.islandbridge.app.data.KeyValueStorage
import com.islandbridge.app.data.PairStore
import com.islandbridge.app.data.PairingRecord
import com.islandbridge.app.data.SecretCipher
import com.islandbridge.app.model.DeviceEdge
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PairStoreTest {

    private class InMemoryStorage : KeyValueStorage {
        val data = mutableMapOf<String, Any>()
        override fun getString(key: String): String? = data[key] as? String
        override fun putString(key: String, value: String?) {
            if (value == null) data.remove(key) else data[key] = value
        }
        override fun getFloat(key: String, default: Float): Float = data[key] as? Float ?: default
        override fun putFloat(key: String, value: Float) { data[key] = value }
        override fun getInt(key: String, default: Int): Int = data[key] as? Int ?: default
        override fun putInt(key: String, value: Int) { data[key] = value }
        override fun getBoolean(key: String, default: Boolean): Boolean = data[key] as? Boolean ?: default
        override fun putBoolean(key: String, value: Boolean) { data[key] = value }
        override fun remove(key: String) { data.remove(key) }
    }

    private class FakeCipher : SecretCipher {
        override fun encrypt(plaintext: String): String = "ENC:" + plaintext.reversed()
        override fun decrypt(encoded: String): String {
            require(encoded.startsWith("ENC:"))
            return encoded.removePrefix("ENC:").reversed()
        }
    }

    @Test
    fun saveGetUpdatePromoteAndClearPairingWithoutStoringPlaintextToken() {
        val storage = InMemoryStorage()
        val store = PairStore(storage, FakeCipher())
        val fp = "ab".repeat(32)

        val record = PairingRecord(
            deviceId = "dev-1",
            token = "super-secret-token",
            assignedEdge = DeviceEdge.RIGHT,
            laptopName = "DEV-LAPTOP",
            port = 47821,
            hostCandidates = listOf("192.168.1.10", "192.168.137.1", "192.168.1.10"),
            certFingerprintSha256 = fp.uppercase(),
        )
        store.savePairing(record)

        // Ensure plaintext token never appears in underlying storage
        assertTrue(storage.data.values.none { it.toString().contains("super-secret-token") })

        val loaded = store.getPairing()!!
        assertEquals("dev-1", loaded.deviceId)
        assertEquals("super-secret-token", loaded.token)
        assertEquals(DeviceEdge.RIGHT, loaded.assignedEdge)
        assertEquals(listOf("192.168.1.10", "192.168.137.1"), loaded.hostCandidates)
        assertEquals(fp, loaded.certFingerprintSha256)

        store.updateAssignedEdge(DeviceEdge.BOTTOM)
        assertEquals(DeviceEdge.BOTTOM, store.getPairing()?.assignedEdge)

        store.recordSuccessfulHost("192.168.137.1")
        assertEquals(listOf("192.168.137.1", "192.168.1.10"), store.getPairing()?.hostCandidates)

        store.recordSuccessfulHost("10.0.0.5")
        assertEquals(
            listOf("10.0.0.5", "192.168.137.1", "192.168.1.10"),
            store.getPairing()?.hostCandidates,
        )

        store.clear()
        assertNull(store.getPairing())
    }

    @Test
    fun preferencesHaveDefaultsAndClampBounds() {
        val store = PairStore(InMemoryStorage(), FakeCipher())
        assertEquals(0.30f, store.edgeBandFraction, 0.0001f)
        assertEquals(160, store.edgeBandHeightDp)
        assertFalse(store.batteryExemptionPrompted)

        store.edgeBandFraction = 1.5f
        assertEquals(1f, store.edgeBandFraction, 0.0001f)
        store.edgeBandFraction = -0.2f
        assertEquals(0f, store.edgeBandFraction, 0.0001f)

        store.edgeBandHeightDp = 500
        assertEquals(200, store.edgeBandHeightDp)
        store.edgeBandHeightDp = 12
        assertEquals(48, store.edgeBandHeightDp)

        store.batteryExemptionPrompted = true
        assertTrue(store.batteryExemptionPrompted)
    }
}
