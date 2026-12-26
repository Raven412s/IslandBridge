package com.islandbridge.app.data

import androidx.room.Embedded
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey
import androidx.room.Relation
import androidx.room.TypeConverter
import com.islandbridge.app.model.TransferState

@Entity(tableName = "transfers")
data class TransferEntity(
    @PrimaryKey val transferId: String,
    val createdAt: String,
    val state: TransferState,
    val totalBytes: Long,
    val bytesSent: Long,
    val fileCount: Int,
    val errorMessage: String? = null,
    val retryCount: Int = 0,
    val nextRetryAtMs: Long = 0L,
    val updatedAtMs: Long = 0L,
)

@Entity(
    tableName = "transfer_files",
    primaryKeys = ["transferId", "fileId"],
    foreignKeys = [
        ForeignKey(
            entity = TransferEntity::class,
            parentColumns = ["transferId"],
            childColumns = ["transferId"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index(value = ["transferId"])],
)
data class TransferFileEntity(
    val transferId: String,
    val fileId: String,
    val relativePath: String,
    val mimeType: String,
    val sizeBytes: Long,
    val bytesSent: Long = 0L,
    val sha256: String? = null,
    val uriString: String? = null,
    val snapshotPath: String? = null,
    val state: TransferState = TransferState.QUEUED,
    val errorMessage: String? = null,
)

data class TransferWithFiles(
    @Embedded val transfer: TransferEntity,
    @Relation(
        parentColumn = "transferId",
        entityColumn = "transferId",
    )
    val files: List<TransferFileEntity>,
)

class TransferStateConverters {
    @TypeConverter
    fun fromState(state: TransferState): String = state.name

    @TypeConverter
    fun toState(value: String): TransferState = TransferState.valueOf(value)
}
