use std::io;
use std::path::Path;
use tokio::fs;
use tokio::io::AsyncWriteExt;

const RETRY_DELAYS_MS: [u64; 4] = [20, 45, 90, 180];

pub async fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).await?;
    }

    let tmp_name = format!(
        ".{}.{}.tmp",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file"),
        uuid::Uuid::new_v4()
    );
    let tmp_path = target.with_file_name(tmp_name);

    let write_res = async {
        let mut file = fs::File::create(&tmp_path).await?;
        file.write_all(bytes).await?;
        file.sync_all().await?;
        Ok::<(), io::Error>(())
    }
    .await;

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(err);
    }

    let mut attempt = 0usize;
    loop {
        match fs::rename(&tmp_path, target).await {
            Ok(()) => return Ok(()),
            Err(err) => {
                // On Windows, rename fails if target exists and isn't replaced atomically
                // or is temporarily locked by AV/indexer.
                let retryable = matches!(
                    err.raw_os_error(),
                    Some(5) | Some(32) | Some(183)
                ) || err.kind() == io::ErrorKind::AlreadyExists
                    || err.kind() == io::ErrorKind::PermissionDenied;

                if retryable && attempt < RETRY_DELAYS_MS.len() {
                    if target.exists() && err.kind() == io::ErrorKind::AlreadyExists {
                        let _ = fs::remove_file(target).await;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(RETRY_DELAYS_MS[attempt]))
                        .await;
                    attempt += 1;
                    continue;
                }

                let _ = fs::remove_file(&tmp_path).await;
                return Err(err);
            }
        }
    }
}

pub async fn atomic_write_string(target: &Path, content: &str) -> io::Result<()> {
    atomic_write_bytes(target, content.as_bytes()).await
}
