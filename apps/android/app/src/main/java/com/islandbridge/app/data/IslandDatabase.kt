package com.islandbridge.app.data

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverters

@Database(
    entities = [TransferEntity::class, TransferFileEntity::class],
    version = 1,
    exportSchema = false,
)
@TypeConverters(TransferStateConverters::class)
abstract class IslandDatabase : RoomDatabase() {

    abstract fun queueDao(): QueueDao

    companion object {
        const val DATABASE_NAME = "islandbridge.db"

        @Volatile
        private var instance: IslandDatabase? = null

        fun getInstance(context: Context): IslandDatabase {
            return instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    IslandDatabase::class.java,
                    DATABASE_NAME,
                ).build().also { instance = it }
            }
        }
    }
}
