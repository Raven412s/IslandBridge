use crate::models::{DISCOVERY_UDP_PORT, PROTOCOL_VERSION};
use mdns_sd::{ServiceDaemon, ServiceInfo};
use std::collections::HashMap;
use std::net::SocketAddr;
use tauri::async_runtime::JoinHandle;
use tokio::net::UdpSocket;

const DISCOVER_QUERY: &str = "ISLANDBRIDGE_DISCOVER_V1";
const BEACON_TYPE: &str = "ISLANDBRIDGE_BEACON_V1";

pub struct DiscoveryService {
    mdns: Option<ServiceDaemon>,
    service_fullname: Option<String>,
    udp_task: Option<JoinHandle<()>>,
}

impl DiscoveryService {
    pub fn start(port: u16, laptop_name: &str, fingerprint_sha256: &str) -> Self {
        let mut mdns_daemon = None;
        let mut fullname = None;

        if let Ok(daemon) = ServiceDaemon::new() {
            let mut props = HashMap::new();
            props.insert("v".to_string(), PROTOCOL_VERSION.to_string());
            props.insert("name".to_string(), laptop_name.to_string());
            props.insert("fp".to_string(), fingerprint_sha256.to_string());
            props.insert("port".to_string(), port.to_string());

            let host_name = format!(
                "{}.local.",
                laptop_name
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
                    .collect::<String>()
            );
            let instance_name = format!("{laptop_name} (IslandBridge)");
            if let Ok(info) = ServiceInfo::new(
                "_islandbridge._tcp.local.",
                &instance_name,
                &host_name,
                "",
                port,
                props,
            ) {
                let info = info.enable_addr_auto();
                let fn_str = info.get_fullname().to_string();
                if daemon.register(info).is_ok() {
                    fullname = Some(fn_str);
                }
            }
            mdns_daemon = Some(daemon);
        }

        let beacon = serde_json::json!({
            "type": BEACON_TYPE,
            "laptopName": laptop_name,
            "port": port,
            "fingerprintSha256": fingerprint_sha256,
            "protocolVersion": PROTOCOL_VERSION,
        })
        .to_string()
        .into_bytes();

        let udp_task = tauri::async_runtime::spawn(async move {
            let addr: SocketAddr = format!("0.0.0.0:{DISCOVERY_UDP_PORT}").parse().unwrap();
            let Ok(socket) = UdpSocket::bind(addr).await else {
                return;
            };
            let mut buf = [0u8; 128];
            loop {
                let Ok((len, peer)) = socket.recv_from(&mut buf).await else {
                    break;
                };
                if len > 64 {
                    continue;
                }
                if let Ok(text) = std::str::from_utf8(&buf[..len]) {
                    if text.trim() == DISCOVER_QUERY {
                        let _ = socket.send_to(&beacon, peer).await;
                    }
                }
            }
        });

        Self {
            mdns: mdns_daemon,
            service_fullname: fullname,
            udp_task: Some(udp_task),
        }
    }

    pub fn stop(&mut self) {
        if let Some(task) = self.udp_task.take() {
            task.abort();
        }
        if let Some(daemon) = self.mdns.take() {
            if let Some(name) = self.service_fullname.take() {
                let _ = daemon.unregister(&name);
            }
            let _ = daemon.shutdown();
        }
    }
}

impl Drop for DiscoveryService {
    fn drop(&mut self) {
        self.stop();
    }
}
