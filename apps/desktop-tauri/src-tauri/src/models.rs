use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const DEFAULT_PORT: u16 = 47821;
pub const DISCOVERY_UDP_PORT: u16 = 47822;
pub const MIN_FREE_SPACE_MARGIN_BYTES: u64 = 64 * 1024 * 1024;
pub const PROTOCOL_VERSION: u32 = 1;
pub const SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceEdge {
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceType {
    Phone,
    Tablet,
    Other,
}

impl Default for DeviceType {
    fn default() -> Self {
        Self::Other
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    KeepBoth,
    Replace,
    Skip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TransferStatus {
    WaitingDest,
    Accepted,
    Transferring,
    Paused,
    Verifying,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub device_type: DeviceType,
    pub edge: DeviceEdge,
    pub paired_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPairedDevice {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub device_type: DeviceType,
    pub edge: DeviceEdge,
    pub paired_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<String>,
    pub token_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigFile {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub paired_devices: Vec<StoredPairedDevice>,
    #[serde(default)]
    pub favorite_folders: Vec<String>,
    #[serde(default)]
    pub external_notes_folder: Option<String>,
    #[serde(default)]
    pub fullscreen_hide: bool,
}

impl Default for ConfigFile {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            port: DEFAULT_PORT,
            paired_devices: Vec::new(),
            favorite_folders: Vec::new(),
            external_notes_folder: None,
            fullscreen_hide: false,
        }
    }
}

fn default_schema_version() -> u32 {
    SCHEMA_VERSION
}

fn default_port() -> u16 {
    DEFAULT_PORT
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum DeviceEvent {
    Paired {
        device: PairedDevice,
    },
    Updated {
        device: PairedDevice,
    },
    Unpaired {
        #[serde(rename = "deviceId")]
        device_id: String,
    },
    PinRotated {
        #[serde(rename = "pairingPin")]
        pairing_pin: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferFileMeta {
    pub file_id: String,
    pub relative_path: String,
    pub size_bytes: u64,
    pub mime_type: String,
    pub bytes_received: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    pub status: TransferStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub final_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRecord {
    pub id: String,
    pub device_id: String,
    pub device_name: String,
    pub edge: DeviceEdge,
    pub status: TransferStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dest_dir: Option<String>,
    pub conflict_policy: ConflictPolicy,
    pub files: Vec<TransferFileMeta>,
    pub total_bytes: u64,
    pub bytes_received: u64,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum TransferEvent {
    Offer {
        transfer: TransferRecord,
    },
    Accepted {
        transfer: TransferRecord,
    },
    Progress {
        #[serde(rename = "transferId")]
        transfer_id: String,
        #[serde(rename = "fileId")]
        file_id: String,
        #[serde(rename = "fileBytesReceived")]
        file_bytes_received: u64,
        #[serde(rename = "totalBytesReceived")]
        total_bytes_received: u64,
        #[serde(rename = "totalBytes")]
        total_bytes: u64,
    },
    Status {
        #[serde(rename = "transferId")]
        transfer_id: String,
        status: TransferStatus,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        transfer: Option<TransferRecord>,
    },
    Completed {
        transfer: TransferRecord,
    },
    Failed {
        #[serde(rename = "transferId")]
        transfer_id: String,
        error: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        transfer: Option<TransferRecord>,
    },
    Dismissed {
        #[serde(rename = "transferId")]
        transfer_id: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaState {
    pub playing: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub source_app: String,
    pub position_ms: i64,
    pub duration_ms: i64,
    pub thumbnail_data_url: Option<String>,
    pub can_seek: bool,
    pub updated_at: String,
}

impl MediaState {
    pub fn empty() -> Self {
        Self {
            playing: false,
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            source_app: String::new(),
            position_ms: 0,
            duration_ms: 0,
            thumbnail_data_url: None,
            can_seek: false,
            updated_at: chrono::Utc::now().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteFrontmatter {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub id: String,
    pub title: String,
    pub excerpt: String,
    pub pinned: bool,
    pub created_at: String,
    pub updated_at: String,
    pub file_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trashed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_conflict: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    pub id: String,
    pub title: String,
    pub excerpt: String,
    pub pinned: bool,
    pub created_at: String,
    pub updated_at: String,
    pub file_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trashed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_conflict: Option<bool>,
    pub body: String,
    pub extra_frontmatter: HashMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesConfig {
    pub internal_dir: String,
    pub external_dir: Option<String>,
    pub external_available: bool,
    pub last_sync_at: Option<String>,
    pub conflict_count: usize,
    pub trash_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum NotesEvent {
    Updated {
        note: NoteSummary,
    },
    Deleted {
        #[serde(rename = "noteId")]
        note_id: String,
    },
    Restored {
        note: NoteSummary,
    },
    Conflict {
        #[serde(rename = "noteId")]
        note_id: String,
        #[serde(rename = "conflictFileName")]
        conflict_file_name: String,
    },
    ExternalStatus {
        #[serde(rename = "externalAvailable")]
        external_available: bool,
        #[serde(rename = "externalDir")]
        external_dir: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    pub laptop_name: String,
    pub port: u16,
    pub host_candidates: Vec<String>,
    pub pairing_pin: String,
    pub cert_fingerprint_sha256: String,
    pub qr_payload: String,
    pub qr_data_url: Option<String>,
    pub send_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkDiagnostics {
    pub host_candidates: Vec<String>,
    pub vpn_detected: bool,
    pub vpn_interfaces: Vec<String>,
    pub firewall_command: String,
    pub recommended_hint: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub width: u32,
    pub height: u32,
    pub work_area_width: u32,
    pub work_area_height: u32,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOfferFileRequest {
    pub file_id: String,
    pub relative_path: String,
    pub size_bytes: u64,
    #[serde(default = "default_mime")]
    pub mime_type: String,
    #[serde(default)]
    pub sha256: Option<String>,
}

fn default_mime() -> String {
    "application/octet-stream".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOfferRequest {
    pub transfer_id: String,
    #[allow(dead_code)]
    pub client_created_at: String,
    pub files: Vec<TransferOfferFileRequest>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOfferResponse {
    pub transfer_id: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dest_free_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_offsets: Option<HashMap<String, u64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferCompleteFileRequest {
    pub file_id: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TransferCompleteRequest {
    pub files: Vec<TransferCompleteFileRequest>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    pub pin: String,
    pub device_name: String,
    #[serde(default)]
    pub device_type: DeviceType,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NoteDraft {
    #[serde(default)]
    pub title: Option<String>,
    pub body: String,
    #[serde(default)]
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NotePatch {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DragOutResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAttachmentResult {
    pub rel_path: String,
}
