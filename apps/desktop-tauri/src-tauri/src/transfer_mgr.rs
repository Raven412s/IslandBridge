use crate::atomic_file::atomic_write_string;
use crate::models::{
    ConflictPolicy, DeviceEdge, TransferCompleteRequest, TransferEvent, TransferFileMeta,
    TransferOfferRequest, TransferOfferResponse, TransferRecord, TransferStatus,
    MIN_FREE_SPACE_MARGIN_BYTES, SCHEMA_VERSION,
};
use crate::path_sanitize::{detect_case_collision, sanitize_relative_path, to_windows_relative_path};
use axum::body::Body;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::sync::Mutex;

const PART_DIR_PREFIX: &str = ".islandbridge-part-";
const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

#[derive(Debug, Clone)]
pub struct TransferError {
    pub status_code: u16,
    pub message: String,
}

impl TransferError {
    pub fn new(status_code: u16, message: impl Into<String>) -> Self {
        Self {
            status_code,
            message: message.into(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransferManifest {
    schema_version: u32,
    transfers: Vec<TransferRecord>,
}

type EventCb = Arc<dyn Fn(TransferEvent) + Send + Sync>;

struct Inner {
    transfers: Vec<TransferRecord>,
    active_cancels: HashMap<String, tokio_util::sync::CancellationToken>,
}

#[derive(Clone)]
pub struct TransferManager {
    manifest_path: PathBuf,
    inner: Arc<Mutex<Inner>>,
    on_event: Arc<Mutex<Option<EventCb>>>,
}

pub fn get_drive_free_space(target_path: &Path) -> Result<u64, String> {
    let mut check = target_path.to_path_buf();
    while !check.exists() {
        if let Some(parent) = check.parent() {
            check = parent.to_path_buf();
        } else {
            break;
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

        let wide: Vec<u16> = check
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut free_available = 0u64;
        let res = unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR::from_raw(wide.as_ptr()),
                Some(&mut free_available),
                None,
                None,
            )
        };
        res.map_err(|e| format!("Unable to read free disk space: {e}"))?;
        Ok(free_available)
    }

    #[cfg(not(windows))]
    {
        let _ = check;
        Ok(10 * 1024 * 1024 * 1024)
    }
}

fn part_dir_for(dest_dir: &str, transfer_id: &str) -> PathBuf {
    PathBuf::from(dest_dir).join(format!("{PART_DIR_PREFIX}{transfer_id}"))
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

async fn hash_file_stream(path: &Path) -> Result<String, std::io::Error> {
    let mut file = fs::File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn keep_both_path(target: &Path) -> PathBuf {
    if !target.exists() {
        return target.to_path_buf();
    }
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let stem = target
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let ext = target.extension().and_then(|e| e.to_str());
    for i in 1..10_000 {
        let candidate_name = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({i}).{e}"),
            _ => format!("{stem} ({i})"),
        };
        let cand = parent.join(candidate_name);
        if !cand.exists() {
            return cand;
        }
    }
    parent.join(format!("{stem}-{}", uuid::Uuid::new_v4()))
}

impl TransferManager {
    pub fn new(manifest_path: PathBuf) -> Self {
        Self {
            manifest_path,
            inner: Arc::new(Mutex::new(Inner {
                transfers: Vec::new(),
                active_cancels: HashMap::new(),
            })),
            on_event: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn set_event_listener(&self, cb: EventCb) {
        *self.on_event.lock().await = Some(cb);
    }

    async fn emit(&self, event: TransferEvent) {
        let cb = self.on_event.lock().await.clone();
        if let Some(f) = cb {
            f(event);
        }
    }

    pub async fn load(&self) -> Result<(), String> {
        let Ok(raw) = fs::read_to_string(&self.manifest_path).await else {
            return Ok(());
        };
        if let Ok(manifest) = serde_json::from_str::<TransferManifest>(&raw) {
            let mut inner = self.inner.lock().await;
            inner.transfers = manifest.transfers;
            for t in &mut inner.transfers {
                if t.status == TransferStatus::Transferring || t.status == TransferStatus::Verifying {
                    t.status = TransferStatus::Paused;
                }
            }
        }
        Ok(())
    }

    async fn save(&self) {
        let snapshot = {
            let inner = self.inner.lock().await;
            serde_json::to_string_pretty(&TransferManifest {
                schema_version: SCHEMA_VERSION,
                transfers: inner.transfers.clone(),
            })
            .ok()
        };
        if let Some(text) = snapshot {
            let _ = atomic_write_string(&self.manifest_path, &format!("{text}\n")).await;
        }
    }

    pub async fn list_transfers(&self) -> Vec<TransferRecord> {
        self.inner.lock().await.transfers.clone()
    }

    pub async fn resolve_device_id(&self, transfer_id: &str) -> Option<String> {
        self.inner
            .lock()
            .await
            .transfers
            .iter()
            .find(|t| t.id == transfer_id)
            .map(|t| t.device_id.clone())
    }

    pub async fn create_offer(
        &self,
        device_id: &str,
        device_name: &str,
        edge: DeviceEdge,
        req: TransferOfferRequest,
    ) -> Result<TransferOfferResponse, TransferError> {
        if req.files.is_empty() {
            return Err(TransferError::new(400, "Offer must contain at least one file"));
        }

        let mut sanitized_paths = Vec::with_capacity(req.files.len());
        let mut files = Vec::with_capacity(req.files.len());
        let mut computed_total = 0u64;

        for f in &req.files {
            let rel = sanitize_relative_path(&f.relative_path)
                .map_err(|e| TransferError::new(400, e))?;
            sanitized_paths.push(rel.clone());
            computed_total = computed_total
                .checked_add(f.size_bytes)
                .ok_or_else(|| TransferError::new(400, "Total size overflow"))?;
            if let Some(sha) = &f.sha256 {
                if !is_valid_sha256_hex(sha) {
                    return Err(TransferError::new(400, "Invalid SHA-256 hex digest"));
                }
            }
            files.push(TransferFileMeta {
                file_id: f.file_id.clone(),
                relative_path: rel,
                size_bytes: f.size_bytes,
                mime_type: f.mime_type.clone(),
                bytes_received: 0,
                sha256: f.sha256.as_ref().map(|s| s.to_ascii_lowercase()),
                status: TransferStatus::WaitingDest,
                final_path: None,
                error: None,
            });
        }

        let collisions = detect_case_collision(&sanitized_paths);
        if !collisions.is_empty() {
            return Err(TransferError::new(
                400,
                format!("Case-insensitive filename collision: {}", collisions.join(", ")),
            ));
        }

        if req.total_bytes != computed_total {
            return Err(TransferError::new(
                400,
                "Offer totalBytes does not match sum of file sizes",
            ));
        }

        // Idempotent re-offer handling (used by polling & resume).
        {
            let mut inner = self.inner.lock().await;
            if let Some(existing) = inner
                .transfers
                .iter_mut()
                .find(|t| t.id == req.transfer_id && t.device_id == device_id)
            {
                match existing.status {
                    TransferStatus::WaitingDest => {
                        return Ok(TransferOfferResponse {
                            transfer_id: existing.id.clone(),
                            status: "WAITING_DEST".to_string(),
                            dest_free_bytes: None,
                            resume_offsets: None,
                            error: None,
                        });
                    }
                    TransferStatus::Accepted
                    | TransferStatus::Transferring
                    | TransferStatus::Paused => {
                        existing.status = TransferStatus::Accepted;
                        let resume_offsets: HashMap<String, u64> = existing
                            .files
                            .iter()
                            .map(|f| (f.file_id.clone(), f.bytes_received))
                            .collect();
                        let cloned = existing.clone();
                        drop(inner);
                        self.save().await;
                        self.emit(TransferEvent::Accepted { transfer: cloned }).await;
                        return Ok(TransferOfferResponse {
                            transfer_id: req.transfer_id,
                            status: "ACCEPTED".to_string(),
                            dest_free_bytes: None,
                            resume_offsets: Some(resume_offsets),
                            error: None,
                        });
                    }
                    TransferStatus::Cancelled | TransferStatus::Failed => {
                        return Ok(TransferOfferResponse {
                            transfer_id: req.transfer_id,
                            status: "REJECTED".to_string(),
                            dest_free_bytes: None,
                            resume_offsets: None,
                            error: existing.error.clone(),
                        });
                    }
                    _ => {}
                }
            }
        }

        let now = chrono::Utc::now().to_rfc3339();
        let record = TransferRecord {
            id: req.transfer_id.clone(),
            device_id: device_id.to_string(),
            device_name: device_name.to_string(),
            edge,
            status: TransferStatus::WaitingDest,
            dest_dir: None,
            conflict_policy: ConflictPolicy::KeepBoth,
            files,
            total_bytes: computed_total,
            bytes_received: 0,
            created_at: now.clone(),
            updated_at: now,
            error: None,
        };

        self.inner.lock().await.transfers.insert(0, record.clone());
        self.save().await;
        self.emit(TransferEvent::Offer { transfer: record }).await;

        Ok(TransferOfferResponse {
            transfer_id: req.transfer_id,
            status: "WAITING_DEST".to_string(),
            dest_free_bytes: None,
            resume_offsets: None,
            error: None,
        })
    }

    pub async fn accept_transfer(
        &self,
        transfer_id: &str,
        dest_dir: &str,
        conflict_policy: ConflictPolicy,
    ) -> Result<TransferRecord, TransferError> {
        let total_bytes = {
            let inner = self.inner.lock().await;
            let rec = inner
                .transfers
                .iter()
                .find(|t| t.id == transfer_id)
                .ok_or_else(|| TransferError::new(404, "Transfer not found"))?;
            if rec.status == TransferStatus::Cancelled {
                return Err(TransferError::new(409, "Transfer already cancelled"));
            }
            rec.total_bytes
        };

        let free_bytes = get_drive_free_space(Path::new(dest_dir))
            .map_err(|e| TransferError::new(400, e))?;
        let required = total_bytes.saturating_add(MIN_FREE_SPACE_MARGIN_BYTES);
        if free_bytes < required {
            return Err(TransferError::new(
                507,
                format!("Not enough free space on destination drive (need {required} bytes, available {free_bytes})"),
            ));
        }

        fs::create_dir_all(part_dir_for(dest_dir, transfer_id))
            .await
            .map_err(|e| TransferError::new(500, format!("Failed to create destination folder: {e}")))?;

        let updated = {
            let mut inner = self.inner.lock().await;
            let rec = inner
                .transfers
                .iter_mut()
                .find(|t| t.id == transfer_id)
                .ok_or_else(|| TransferError::new(404, "Transfer not found"))?;
            rec.dest_dir = Some(dest_dir.to_string());
            rec.conflict_policy = conflict_policy;
            rec.status = TransferStatus::Accepted;
            rec.updated_at = chrono::Utc::now().to_rfc3339();
            rec.clone()
        };
        self.save().await;
        self.emit(TransferEvent::Accepted {
            transfer: updated.clone(),
        })
        .await;
        Ok(updated)
    }

    pub async fn get_file_status(&self, transfer_id: &str, file_id: &str) -> Option<(u64, u64)> {
        let (dest_dir, rel_path, size_bytes) = {
            let inner = self.inner.lock().await;
            let rec = inner.transfers.iter().find(|t| t.id == transfer_id)?;
            let f = rec.files.iter().find(|f| f.file_id == file_id)?;
            if f.status == TransferStatus::Completed {
                return Some((f.size_bytes, f.size_bytes));
            }
            (rec.dest_dir.clone(), f.relative_path.clone(), f.size_bytes)
        };

        let Some(dest) = dest_dir else {
            return Some((0, size_bytes));
        };
        let win_rel = to_windows_relative_path(&rel_path).ok()?;
        let part_path = part_dir_for(&dest, transfer_id).join(format!("{win_rel}.part"));
        let disk_size = fs::metadata(&part_path)
            .await
            .map(|m| m.len().min(size_bytes))
            .unwrap_or(0);
        Some((disk_size, size_bytes))
    }

    pub async fn write_file_chunk(
        &self,
        transfer_id: &str,
        file_id: &str,
        offset: u64,
        total_size: u64,
        body: Body,
    ) -> Result<u64, TransferError> {
        let (dest_dir, rel_path, cancel_token) = {
            let mut inner = self.inner.lock().await;
            let rec = inner
                .transfers
                .iter_mut()
                .find(|t| t.id == transfer_id)
                .ok_or_else(|| TransferError::new(404, "Transfer not found"))?;
            if rec.status == TransferStatus::Cancelled {
                return Err(TransferError::new(409, "Transfer cancelled"));
            }
            if rec.status == TransferStatus::Paused {
                return Err(TransferError::new(409, "Transfer paused"));
            }
            let dest = rec
                .dest_dir
                .clone()
                .ok_or_else(|| TransferError::new(409, "Destination folder not selected yet"))?;
            let f = rec
                .files
                .iter_mut()
                .find(|f| f.file_id == file_id)
                .ok_or_else(|| TransferError::new(404, "File not found in transfer"))?;
            if total_size != f.size_bytes {
                return Err(TransferError::new(400, "Content-Range total size mismatch"));
            }
            rec.status = TransferStatus::Transferring;
            f.status = TransferStatus::Transferring;
            let rel = f.relative_path.clone();
            let token = inner
                .active_cancels
                .entry(transfer_id.to_string())
                .or_insert_with(tokio_util::sync::CancellationToken::new)
                .clone();
            (dest, rel, token)
        };

        let win_rel = to_windows_relative_path(&rel_path)
            .map_err(|e| TransferError::new(400, e))?;
        let part_path = part_dir_for(&dest_dir, transfer_id).join(format!("{win_rel}.part"));
        if let Some(parent) = part_path.parent() {
            fs::create_dir_all(parent)
                .await
                .map_err(|e| TransferError::new(500, format!("Failed to create subdir: {e}")))?;
        }

        let mut file = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .read(true)
            .open(&part_path)
            .await
            .map_err(|e| TransferError::new(500, format!("Failed to open part file: {e}")))?;

        let cur_len = file
            .metadata()
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        if offset > cur_len {
            return Err(TransferError::new(
                409,
                format!("Offset {offset} exceeds current part size {cur_len}"),
            ));
        }
        file.seek(SeekFrom::Start(offset))
            .await
            .map_err(|e| TransferError::new(500, format!("Failed to seek part file: {e}")))?;

        let mut stream = body.into_data_stream();
        let mut cursor = offset;
        let mut last_emit = std::time::Instant::now();

        while let Some(chunk_res) = tokio::select! {
            _ = cancel_token.cancelled() => {
                return Err(TransferError::new(409, "Transfer paused or cancelled"));
            }
            next = stream.next() => next,
        } {
            let chunk = chunk_res
                .map_err(|e| TransferError::new(400, format!("Upload stream error: {e}")))?;
            if cursor.saturating_add(chunk.len() as u64) > total_size {
                return Err(TransferError::new(400, "Chunk exceeds declared file size"));
            }
            if let Err(err) = file.write_all(&chunk).await {
                if err.raw_os_error() == Some(112) {
                    let msg = "Out of disk space on destination drive".to_string();
                    self.mark_failed(transfer_id, &msg).await;
                    return Err(TransferError::new(507, msg));
                }
                return Err(TransferError::new(500, format!("Disk write error: {err}")));
            }
            cursor += chunk.len() as u64;

            if last_emit.elapsed() >= std::time::Duration::from_millis(64) {
                last_emit = std::time::Instant::now();
                if let Some((total_recv, total)) =
                    self.update_file_bytes(transfer_id, file_id, cursor).await
                {
                    self.emit(TransferEvent::Progress {
                        transfer_id: transfer_id.to_string(),
                        file_id: file_id.to_string(),
                        file_bytes_received: cursor,
                        total_bytes_received: total_recv,
                        total_bytes: total,
                    })
                    .await;
                }
            }
        }

        file.flush()
            .await
            .map_err(|e| TransferError::new(500, format!("Flush error: {e}")))?;

        let new_bytes = fs::metadata(&part_path)
            .await
            .map(|m| m.len())
            .unwrap_or(cursor);

        if let Some((total_recv, total)) =
            self.update_file_bytes(transfer_id, file_id, new_bytes).await
        {
            self.emit(TransferEvent::Progress {
                transfer_id: transfer_id.to_string(),
                file_id: file_id.to_string(),
                file_bytes_received: new_bytes,
                total_bytes_received: total_recv,
                total_bytes: total,
            })
            .await;
        }

        Ok(new_bytes)
    }

    async fn update_file_bytes(
        &self,
        transfer_id: &str,
        file_id: &str,
        bytes: u64,
    ) -> Option<(u64, u64)> {
        let mut inner = self.inner.lock().await;
        let rec = inner.transfers.iter_mut().find(|t| t.id == transfer_id)?;
        let f = rec.files.iter_mut().find(|f| f.file_id == file_id)?;
        f.bytes_received = bytes.min(f.size_bytes);
        let total_recv: u64 = rec.files.iter().map(|x| x.bytes_received).sum();
        rec.bytes_received = total_recv;
        rec.updated_at = chrono::Utc::now().to_rfc3339();
        Some((total_recv, rec.total_bytes))
    }

    pub async fn complete_transfer(
        &self,
        transfer_id: &str,
        req: TransferCompleteRequest,
    ) -> Result<TransferRecord, TransferError> {
        let (dest_dir, policy, files) = {
            let mut inner = self.inner.lock().await;
            let rec = inner
                .transfers
                .iter_mut()
                .find(|t| t.id == transfer_id)
                .ok_or_else(|| TransferError::new(404, "Transfer not found"))?;
            if rec.status == TransferStatus::Cancelled {
                return Err(TransferError::new(409, "Transfer cancelled"));
            }
            let dest = rec
                .dest_dir
                .clone()
                .ok_or_else(|| TransferError::new(409, "Destination folder missing"))?;
            rec.status = TransferStatus::Verifying;
            (dest, rec.conflict_policy, rec.files.clone())
        };

        let expected_hashes: HashMap<String, String> = req
            .files
            .into_iter()
            .map(|f| (f.file_id, f.sha256.to_ascii_lowercase()))
            .collect();

        let part_root = part_dir_for(&dest_dir, transfer_id);
        let dest_root = PathBuf::from(&dest_dir);

        // Phase A: verify every file's SHA-256 against the client's digest.
        let mut verified_entries = Vec::with_capacity(files.len());
        for f in &files {
            let expected = expected_hashes
                .get(&f.file_id)
                .ok_or_else(|| TransferError::new(400, format!("Missing SHA-256 for {}", f.file_id)))?;
            if !is_valid_sha256_hex(expected) {
                return Err(TransferError::new(400, "Invalid SHA-256 hex digest"));
            }
            let win_rel = to_windows_relative_path(&f.relative_path)
                .map_err(|e| TransferError::new(400, e))?;
            let part_path = part_root.join(format!("{win_rel}.part"));

            let actual = if f.size_bytes == 0 && !part_path.exists() {
                EMPTY_SHA256.to_string()
            } else {
                hash_file_stream(&part_path)
                    .await
                    .map_err(|e| TransferError::new(500, format!("Failed to read part file: {e}")))?
            };

            if actual != *expected {
                let msg = format!("Checksum mismatch for {}", f.relative_path);
                self.mark_failed(transfer_id, &msg).await;
                return Err(TransferError::new(422, msg));
            }
            verified_entries.push((f.file_id.clone(), win_rel, part_path, actual));
        }

        // Phase B: move verified files atomically into final destinations.
        let mut final_paths: HashMap<String, (String, String)> = HashMap::new();
        for (file_id, win_rel, part_path, actual_sha) in verified_entries {
            let raw_target = dest_root.join(&win_rel);
            if let Some(parent) = raw_target.parent() {
                fs::create_dir_all(parent)
                    .await
                    .map_err(|e| TransferError::new(500, format!("Failed to create target dir: {e}")))?;
            }

            let final_target = if raw_target.exists() {
                match policy {
                    ConflictPolicy::KeepBoth => keep_both_path(&raw_target),
                    ConflictPolicy::Replace => {
                        let _ = fs::remove_file(&raw_target).await;
                        raw_target
                    }
                    ConflictPolicy::Skip => {
                        let _ = fs::remove_file(&part_path).await;
                        final_paths.insert(file_id, (raw_target.to_string_lossy().to_string(), actual_sha));
                        continue;
                    }
                }
            } else {
                raw_target
            };

            if part_path.exists() {
                fs::rename(&part_path, &final_target)
                    .await
                    .map_err(|e| TransferError::new(500, format!("Failed to finalize file: {e}")))?;
            } else {
                let _ = fs::File::create(&final_target).await;
            }
            final_paths.insert(
                file_id,
                (final_target.to_string_lossy().to_string(), actual_sha),
            );
        }

        let _ = fs::remove_dir_all(&part_root).await;

        let completed = {
            let mut inner = self.inner.lock().await;
            inner.active_cancels.remove(transfer_id);
            let rec = inner
                .transfers
                .iter_mut()
                .find(|t| t.id == transfer_id)
                .ok_or_else(|| TransferError::new(404, "Transfer not found"))?;
            for f in &mut rec.files {
                if let Some((fp, sha)) = final_paths.get(&f.file_id) {
                    f.final_path = Some(fp.clone());
                    f.sha256 = Some(sha.clone());
                    f.bytes_received = f.size_bytes;
                    f.status = TransferStatus::Completed;
                }
            }
            rec.bytes_received = rec.total_bytes;
            rec.status = TransferStatus::Completed;
            rec.updated_at = chrono::Utc::now().to_rfc3339();
            rec.clone()
        };
        self.save().await;
        self.emit(TransferEvent::Completed {
            transfer: completed.clone(),
        })
        .await;
        Ok(completed)
    }

    pub async fn pause_transfer(&self, transfer_id: &str) -> Result<(), String> {
        let updated = {
            let mut inner = self.inner.lock().await;
            if let Some(tok) = inner.active_cancels.remove(transfer_id) {
                tok.cancel();
            }
            let Some(rec) = inner.transfers.iter_mut().find(|t| t.id == transfer_id) else {
                return Err("Transfer not found".to_string());
            };
            if rec.status == TransferStatus::Completed || rec.status == TransferStatus::Cancelled {
                return Ok(());
            }
            rec.status = TransferStatus::Paused;
            rec.updated_at = chrono::Utc::now().to_rfc3339();
            rec.clone()
        };
        self.save().await;
        self.emit(TransferEvent::Status {
            transfer_id: transfer_id.to_string(),
            status: TransferStatus::Paused,
            error: None,
            transfer: Some(updated),
        })
        .await;
        Ok(())
    }

    pub async fn resume_transfer(&self, transfer_id: &str) -> Result<TransferRecord, String> {
        let updated = {
            let mut inner = self.inner.lock().await;
            let rec = inner
                .transfers
                .iter_mut()
                .find(|t| t.id == transfer_id)
                .ok_or_else(|| "Transfer not found".to_string())?;
            if rec.status == TransferStatus::Cancelled {
                return Err("Transfer already cancelled".to_string());
            }
            rec.status = TransferStatus::Accepted;
            rec.updated_at = chrono::Utc::now().to_rfc3339();
            rec.clone()
        };
        self.save().await;
        self.emit(TransferEvent::Accepted {
            transfer: updated.clone(),
        })
        .await;
        Ok(updated)
    }

    pub async fn cancel_transfer(&self, transfer_id: &str) -> Result<(), String> {
        let (dest_dir, updated) = {
            let mut inner = self.inner.lock().await;
            if let Some(tok) = inner.active_cancels.remove(transfer_id) {
                tok.cancel();
            }
            let Some(rec) = inner.transfers.iter_mut().find(|t| t.id == transfer_id) else {
                return Ok(());
            };
            rec.status = TransferStatus::Cancelled;
            rec.updated_at = chrono::Utc::now().to_rfc3339();
            (rec.dest_dir.clone(), rec.clone())
        };
        if let Some(dest) = dest_dir {
            let _ = fs::remove_dir_all(part_dir_for(&dest, transfer_id)).await;
        }
        self.save().await;
        self.emit(TransferEvent::Status {
            transfer_id: transfer_id.to_string(),
            status: TransferStatus::Cancelled,
            error: None,
            transfer: Some(updated),
        })
        .await;
        Ok(())
    }

    pub async fn dismiss_transfer(&self, transfer_id: &str) {
        self.inner
            .lock()
            .await
            .transfers
            .retain(|t| t.id != transfer_id);
        self.save().await;
        self.emit(TransferEvent::Dismissed {
            transfer_id: transfer_id.to_string(),
        })
        .await;
    }

    async fn mark_failed(&self, transfer_id: &str, message: &str) {
        let updated = {
            let mut inner = self.inner.lock().await;
            inner.active_cancels.remove(transfer_id);
            let Some(rec) = inner.transfers.iter_mut().find(|t| t.id == transfer_id) else {
                return;
            };
            rec.status = TransferStatus::Failed;
            rec.error = Some(message.to_string());
            rec.updated_at = chrono::Utc::now().to_rfc3339();
            rec.clone()
        };
        self.save().await;
        self.emit(TransferEvent::Failed {
            transfer_id: transfer_id.to_string(),
            error: message.to_string(),
            transfer: Some(updated),
        })
        .await;
    }
}
