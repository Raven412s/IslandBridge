use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct AppPaths {
    #[allow(dead_code)]
    pub root: PathBuf,
    pub config_path: PathBuf,
    pub transfers_path: PathBuf,
    pub tls_dir: PathBuf,
    pub notes_internal_dir: PathBuf,
}

impl AppPaths {
    pub fn resolve(base_override: Option<&Path>) -> Self {
        let root = match base_override {
            Some(dir) => dir.to_path_buf(),
            None => {
                let local_app_data = std::env::var_os("LOCALAPPDATA")
                    .map(PathBuf::from)
                    .or_else(|| {
                        std::env::var_os("USERPROFILE")
                            .map(|h| PathBuf::from(h).join("AppData").join("Local"))
                    })
                    .unwrap_or_else(|| PathBuf::from("."));
                local_app_data.join("IslandBridge")
            }
        };

        Self {
            config_path: root.join("config.json"),
            transfers_path: root.join("transfers.json"),
            tls_dir: root.join("tls"),
            notes_internal_dir: root.join("notes-internal"),
            root,
        }
    }
}
