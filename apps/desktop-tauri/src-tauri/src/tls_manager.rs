use crate::atomic_file::atomic_write_string;
use rcgen::{
    CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa, KeyPair,
    KeyUsagePurpose, SanType, PKCS_ECDSA_P256_SHA256,
};
use sha2::{Digest, Sha256};
use std::io::Cursor;
use std::path::Path;
use tokio::fs;

#[derive(Debug, Clone)]
pub struct TlsIdentity {
    pub key_pem: String,
    pub cert_pem: String,
    pub fingerprint_sha256: String,
}

fn compute_cert_fingerprint_sha256(cert_pem: &str) -> Result<String, String> {
    let mut reader = Cursor::new(cert_pem.as_bytes());
    let cert_der = rustls_pemfile::certs(&mut reader)
        .next()
        .ok_or_else(|| "No CERTIFICATE block found in cert.pem".to_string())?
        .map_err(|e| format!("Failed to parse cert.pem: {e}"))?;

    let digest = Sha256::digest(cert_der.as_ref());
    Ok(hex::encode(digest))
}

pub async fn ensure_tls_identity(tls_dir: &Path) -> Result<TlsIdentity, String> {
    let key_path = tls_dir.join("key.pem");
    let cert_path = tls_dir.join("cert.pem");

    if let (Ok(key_pem), Ok(cert_pem)) = (
        fs::read_to_string(&key_path).await,
        fs::read_to_string(&cert_path).await,
    ) {
        if let Ok(fingerprint_sha256) = compute_cert_fingerprint_sha256(&cert_pem) {
            // Confirm private key parses cleanly before reusing.
            let mut key_reader = Cursor::new(key_pem.as_bytes());
            if rustls_pemfile::private_key(&mut key_reader)
                .ok()
                .flatten()
                .is_some()
            {
                return Ok(TlsIdentity {
                    key_pem,
                    cert_pem,
                    fingerprint_sha256,
                });
            }
        }
    }

    let key_pair = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)
        .map_err(|e| format!("Failed to generate ECDSA P-256 keypair: {e}"))?;

    let mut params = CertificateParams::default();
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, "IslandBridge");
    params.distinguished_name = dn;
    params.is_ca = IsCa::NoCa;
    params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    params.subject_alt_names = vec![
        SanType::DnsName("localhost".try_into().unwrap()),
        SanType::IpAddress("127.0.0.1".parse().unwrap()),
    ];
    let now = chrono::Utc::now();
    params.not_before = rcgen::date_time_ymd(
        now.format("%Y").to_string().parse().unwrap_or(2026),
        now.format("%m").to_string().parse().unwrap_or(1),
        now.format("%d").to_string().parse().unwrap_or(1),
    );
    params.not_after = rcgen::date_time_ymd(
        now.format("%Y").to_string().parse().unwrap_or(2026) + 10,
        now.format("%m").to_string().parse().unwrap_or(1),
        now.format("%d").to_string().parse().unwrap_or(1),
    );

    let cert = params
        .self_signed(&key_pair)
        .map_err(|e| format!("Failed to self-sign TLS certificate: {e}"))?;

    let cert_pem = cert.pem();
    let key_pem = key_pair.serialize_pem();
    let fingerprint_sha256 = compute_cert_fingerprint_sha256(&cert_pem)?;

    atomic_write_string(&key_path, &key_pem)
        .await
        .map_err(|e| format!("Failed to write key.pem: {e}"))?;
    atomic_write_string(&cert_path, &cert_pem)
        .await
        .map_err(|e| format!("Failed to write cert.pem: {e}"))?;

    Ok(TlsIdentity {
        key_pem,
        cert_pem,
        fingerprint_sha256,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn generates_persists_and_reuses_ecdsa_cert_with_same_fingerprint() {
        let dir = std::env::temp_dir().join(format!("ib-tls-test-{}", uuid::Uuid::new_v4()));
        let first = ensure_tls_identity(&dir).await.unwrap();
        assert_eq!(first.fingerprint_sha256.len(), 64);
        assert!(first
            .fingerprint_sha256
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));

        let second = ensure_tls_identity(&dir).await.unwrap();
        assert_eq!(first.fingerprint_sha256, second.fingerprint_sha256);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
