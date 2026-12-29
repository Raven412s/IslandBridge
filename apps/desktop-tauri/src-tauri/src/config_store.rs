use crate::atomic_file::atomic_write_string;
use crate::models::{ConfigFile, DeviceEdge, DeviceType, PairedDevice, StoredPairedDevice};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs;
use tokio::sync::Mutex;

#[derive(Debug, Clone)]
pub struct PublicConfig {
    pub port: u16,
    pub paired_devices: Vec<PairedDevice>,
    pub favorite_folders: Vec<String>,
    pub external_notes_folder: Option<String>,
    pub fullscreen_hide: bool,
}

fn generate_pin() -> String {
    let mut rng = rand::thread_rng();
    let n: u32 = rng.next_u32() % 1_000_000;
    format!("{n:06}")
}

fn hash_token(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn to_public_device(stored: &StoredPairedDevice) -> PairedDevice {
    PairedDevice {
        id: stored.id.clone(),
        name: stored.name.clone(),
        device_type: stored.device_type,
        edge: stored.edge,
        paired_at: stored.paired_at.clone(),
        last_seen_at: stored.last_seen_at.clone(),
    }
}

async fn read_valid_config(path: &Path) -> Option<(ConfigFile, String)> {
    let raw = fs::read_to_string(path).await.ok()?;
    let config: ConfigFile = serde_json::from_str(&raw).ok()?;
    Some((config, raw))
}

struct Inner {
    data: ConfigFile,
    pairing_pin: String,
}

#[derive(Clone)]
pub struct ConfigStore {
    config_path: PathBuf,
    backup_path: PathBuf,
    inner: Arc<Mutex<Inner>>,
}

impl ConfigStore {
    pub fn new(config_path: PathBuf) -> Self {
        let backup_path = PathBuf::from(format!("{}.bak", config_path.display()));
        Self {
            config_path,
            backup_path,
            inner: Arc::new(Mutex::new(Inner {
                data: ConfigFile::default(),
                pairing_pin: generate_pin(),
            })),
        }
    }

    pub async fn load(&self) -> Result<(), String> {
        let mut inner = self.inner.lock().await;
        inner.pairing_pin = generate_pin();

        if let Some((cfg, _)) = read_valid_config(&self.config_path).await {
            inner.data = cfg;
            return Ok(());
        }

        if let Some((bak_cfg, _)) = read_valid_config(&self.backup_path).await {
            let text = serde_json::to_string_pretty(&bak_cfg)
                .map_err(|e| format!("Failed to serialize backup config: {e}"))?;
            atomic_write_string(&self.config_path, &format!("{text}\n"))
                .await
                .map_err(|e| format!("Failed to restore config.json: {e}"))?;
            inner.data = bak_cfg;
            return Ok(());
        }

        let defaults = ConfigFile::default();
        let text = serde_json::to_string_pretty(&defaults)
            .map_err(|e| format!("Failed to serialize default config: {e}"))?;
        atomic_write_string(&self.config_path, &format!("{text}\n"))
            .await
            .map_err(|e| format!("Failed to write default config.json: {e}"))?;
        inner.data = defaults;
        Ok(())
    }

    pub async fn get_config(&self) -> PublicConfig {
        let inner = self.inner.lock().await;
        PublicConfig {
            port: inner.data.port,
            paired_devices: inner.data.paired_devices.iter().map(to_public_device).collect(),
            favorite_folders: inner.data.favorite_folders.clone(),
            external_notes_folder: inner.data.external_notes_folder.clone(),
            fullscreen_hide: inner.data.fullscreen_hide,
        }
    }

    pub async fn get_pairing_pin(&self) -> String {
        self.inner.lock().await.pairing_pin.clone()
    }

    pub async fn rotate_pairing_pin(&self) -> String {
        let mut inner = self.inner.lock().await;
        let mut next = generate_pin();
        while next == inner.pairing_pin {
            next = generate_pin();
        }
        inner.pairing_pin = next.clone();
        next
    }

    pub async fn verify_pin(&self, candidate: &str) -> bool {
        let current = self.inner.lock().await.pairing_pin.clone();
        constant_time_eq(candidate.as_bytes(), current.as_bytes())
    }

    pub async fn add_paired_device(
        &self,
        name: &str,
        device_type: DeviceType,
        edge: DeviceEdge,
    ) -> Result<(PairedDevice, String), String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Device name must not be empty".to_string());
        }

        self.mutate(|draft| {
            let mut token_bytes = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut token_bytes);
            let token = URL_SAFE_NO_PAD.encode(token_bytes);
            let token_hash = hex::encode(hash_token(&token));
            let now_iso = chrono::Utc::now().to_rfc3339();

            if let Some(existing) = draft.paired_devices.iter_mut().find(|d| {
                d.device_type == device_type
                    && d.name.trim().eq_ignore_ascii_case(trimmed)
            }) {
                existing.name = trimmed.to_string();
                existing.paired_at = now_iso;
                existing.token_hash = token_hash;
                return Ok(((to_public_device(existing), token), true));
            }

            let stored = StoredPairedDevice {
                id: uuid::Uuid::new_v4().to_string(),
                name: trimmed.to_string(),
                device_type,
                edge,
                paired_at: now_iso,
                last_seen_at: None,
                token_hash,
            };
            let pub_device = to_public_device(&stored);
            draft.paired_devices.push(stored);
            Ok(((pub_device, token), true))
        })
        .await
    }

    pub async fn verify_token(&self, token: &str) -> Option<PairedDevice> {
        if token.is_empty() {
            return None;
        }
        let candidate = hash_token(token);
        let mut inner = self.inner.lock().await;
        let mut matched_idx = None;
        for (idx, stored) in inner.data.paired_devices.iter().enumerate() {
            if let Ok(stored_bytes) = hex::decode(&stored.token_hash) {
                if constant_time_eq(&stored_bytes, &candidate) {
                    matched_idx = Some(idx);
                }
            }
        }
        let idx = matched_idx?;
        let now = chrono::Utc::now().to_rfc3339();
        inner.data.paired_devices[idx].last_seen_at = Some(now);
        Some(to_public_device(&inner.data.paired_devices[idx]))
    }

    pub async fn update_device_edge(
        &self,
        device_id: &str,
        edge: DeviceEdge,
    ) -> Result<PairedDevice, String> {
        self.mutate(|draft| {
            let target = draft
                .paired_devices
                .iter_mut()
                .find(|d| d.id == device_id)
                .ok_or_else(|| format!("Paired device not found: {device_id}"))?;
            target.edge = edge;
            Ok((to_public_device(target), true))
        })
        .await
    }

    pub async fn unpair_device(&self, device_id: &str) -> Result<bool, String> {
        self.mutate(|draft| {
            if let Some(pos) = draft.paired_devices.iter().position(|d| d.id == device_id) {
                draft.paired_devices.remove(pos);
                Ok((true, true))
            } else {
                Ok((false, false))
            }
        })
        .await
    }

    pub async fn set_favorite_folders(&self, dirs: Vec<String>) -> Result<Vec<String>, String> {
        let mut seen = std::collections::HashSet::new();
        let mut cleaned = Vec::new();
        for dir in dirs {
            let trimmed = dir.trim().to_string();
            if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
                cleaned.push(trimmed);
            }
        }
        self.mutate(|draft| {
            draft.favorite_folders = cleaned.clone();
            Ok((draft.favorite_folders.clone(), true))
        })
        .await
    }

    pub async fn set_external_notes_folder(&self, dir: Option<String>) -> Result<(), String> {
        let normalized = dir.and_then(|d| {
            let t = d.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        });
        self.mutate(|draft| {
            draft.external_notes_folder = normalized.clone();
            Ok(((), true))
        })
        .await
    }

    pub async fn set_fullscreen_hide(&self, enabled: bool) -> Result<(), String> {
        self.mutate(|draft| {
            draft.fullscreen_hide = enabled;
            Ok(((), true))
        })
        .await
    }

    async fn mutate<T, F>(&self, updater: F) -> Result<T, String>
    where
        F: FnOnce(&mut ConfigFile) -> Result<(T, bool), String>,
    {
        let mut inner = self.inner.lock().await;
        let mut draft = inner.data.clone();
        let (result, changed) = updater(&mut draft)?;
        if !changed {
            return Ok(result);
        }

        let snapshot = serde_json::to_string_pretty(&draft)
            .map_err(|e| format!("Failed to serialize config: {e}"))?;
        let snapshot = format!("{snapshot}\n");

        if let Some((_, existing_raw)) = read_valid_config(&self.config_path).await {
            let _ = atomic_write_string(&self.backup_path, &existing_raw).await;
        }
        atomic_write_string(&self.config_path, &snapshot)
            .await
            .map_err(|e| format!("Failed to save config.json: {e}"))?;

        let last_seen: HashMap<String, String> = inner
            .data
            .paired_devices
            .iter()
            .filter_map(|d| d.last_seen_at.as_ref().map(|t| (d.id.clone(), t.clone())))
            .collect();
        for device in &mut draft.paired_devices {
            if let Some(current_ts) = last_seen.get(&device.id) {
                if device.last_seen_at.as_ref().map_or(true, |t| current_ts > t) {
                    device.last_seen_at = Some(current_ts.clone());
                }
            }
        }
        inner.data = draft;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn deduplicates_repaired_device_and_rotates_token() {
        let dir = std::env::temp_dir().join(format!("ib-cfg-test-{}", uuid::Uuid::new_v4()));
        let store = ConfigStore::new(dir.join("config.json"));
        store.load().await.unwrap();

        let (d1, t1) = store
            .add_paired_device("Samsung SM-X115", DeviceType::Tablet, DeviceEdge::Left)
            .await
            .unwrap();
        let (d2, t2) = store
            .add_paired_device("samsung sm-x115", DeviceType::Tablet, DeviceEdge::Right)
            .await
            .unwrap();
        assert_eq!(d1.id, d2.id);
        assert_eq!(d2.edge, DeviceEdge::Left);
        assert_eq!(store.get_config().await.paired_devices.len(), 1);
        assert!(store.verify_token(&t1).await.is_none());
        assert_eq!(store.verify_token(&t2).await.unwrap().id, d1.id);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
