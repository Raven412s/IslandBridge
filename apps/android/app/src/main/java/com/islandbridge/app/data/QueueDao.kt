package com.islandbridge.app.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import com.islandbridge.app.model.TransferState
import kotlinx.coroutines.flow.Flow

@Dao
interface QueueDao {

    @Transaction
    @Query("SELECT * FROM transfers ORDER BY updatedAtMs DESC")
    fun observeAll(): Flow<List<TransferWithFiles>>

    @Transaction
    @Query("SELECT * FROM transfers WHERE state IN ('QUEUED', 'WAITING_DEST', 'TRANSFERRING') ORDER BY createdAt ASC, updatedAtMs ASC")
    suspend fun getPending(): List<TransferWithFiles>

    @Transaction
    @Query("SELECT * FROM transfers WHERE transferId = :transferId")
    suspend fun getById(transferId: String): TransferWithFiles?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertTransfer(transfer: TransferEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertFiles(files: List<TransferFileEntity>)

    @Transaction
    suspend fun insertTransferWithFiles(transfer: TransferEntity, files: List<TransferFileEntity>) {
        insertTransfer(transfer)
        insertFiles(files)
    }

    @Query("UPDATE transfers SET state = :state, errorMessage = :errorMessage, updatedAtMs = :updatedAtMs WHERE transferId = :transferId")
    suspend fun updateTransferState(
        transferId: String,
        state: TransferState,
        errorMessage: String? = null,
        updatedAtMs: Long = System.currentTimeMillis(),
    )

    @Query("UPDATE transfers SET bytesSent = :bytesSent, updatedAtMs = :updatedAtMs WHERE transferId = :transferId")
    suspend fun updateTransferProgress(
        transferId: String,
        bytesSent: Long,
        updatedAtMs: Long = System.currentTimeMillis(),
    )

    @Query("UPDATE transfers SET retryCount = :retryCount, nextRetryAtMs = :nextRetryAtMs, updatedAtMs = :updatedAtMs WHERE transferId = :transferId")
    suspend fun updateTransferRetry(
        transferId: String,
        retryCount: Int,
        nextRetryAtMs: Long,
        updatedAtMs: Long = System.currentTimeMillis(),
    )

    @Query("UPDATE transfer_files SET bytesSent = :bytesSent, state = :state WHERE transferId = :transferId AND fileId = :fileId")
    suspend fun updateFileProgress(
        transferId: String,
        fileId: String,
        bytesSent: Long,
        state: TransferState = TransferState.TRANSFERRING,
    )

    @Query("UPDATE transfer_files SET sha256 = :sha256 WHERE transferId = :transferId AND fileId = :fileId")
    suspend fun updateFileSha256(transferId: String, fileId: String, sha256: String)

    @Query("UPDATE transfer_files SET bytesSent = sizeBytes, sha256 = :sha256, state = 'COMPLETED', errorMessage = NULL WHERE transferId = :transferId AND fileId = :fileId")
    suspend fun updateFileCompleted(transferId: String, fileId: String, sha256: String)

    @Query("UPDATE transfer_files SET state = :state, errorMessage = :errorMessage WHERE transferId = :transferId AND fileId = :fileId")
    suspend fun updateFileState(
        transferId: String,
        fileId: String,
        state: TransferState,
        errorMessage: String? = null,
    )

    @Query("UPDATE transfer_files SET snapshotPath = NULL WHERE transferId = :transferId")
    suspend fun clearSnapshotPaths(transferId: String)

    @Query("DELETE FROM transfers WHERE transferId = :transferId")
    suspend fun deleteTransfer(transferId: String)

    @Query("DELETE FROM transfers WHERE state = 'COMPLETED'")
    suspend fun deleteCompleted()

    @Query("SELECT COALESCE(SUM(sizeBytes), 0) FROM transfer_files WHERE snapshotPath IS NOT NULL AND state != 'COMPLETED'")
    fun totalSnapshotBytes(): Flow<Long>
}
