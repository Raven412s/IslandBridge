use crate::models::NetworkDiagnostics;
use regex::Regex;
use std::collections::HashSet;
use std::net::IpAddr;
use std::sync::OnceLock;

fn vpn_substring_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)wireguard|wintun|tailscale|zerotier|proton|nordlynx|mullvad|openvpn|vpn")
            .unwrap()
    })
}

fn vpn_token_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(^|[^a-z0-9])(tun\d*|tap\d*|wg\d*|ppp\d*)([^a-z0-9]|$)").unwrap()
    })
}

fn is_vpn_interface_name(name: &str) -> bool {
    vpn_substring_re().is_match(name) || vpn_token_re().is_match(name)
}

pub fn get_network_diagnostics(port: u16) -> NetworkDiagnostics {
    let mut host_candidates = Vec::new();
    let mut seen_hosts = HashSet::new();
    let mut vpn_interfaces = Vec::new();
    let mut seen_vpn = HashSet::new();

    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if iface.is_loopback() {
                continue;
            }
            if let IpAddr::V4(ipv4) = iface.ip() {
                let addr_str = ipv4.to_string();
                if !addr_str.starts_with("169.254.") && seen_hosts.insert(addr_str.clone()) {
                    host_candidates.push(addr_str);
                }
            }
            if is_vpn_interface_name(&iface.name) && seen_vpn.insert(iface.name.clone()) {
                vpn_interfaces.push(iface.name);
            }
        }
    }

    let vpn_detected = !vpn_interfaces.is_empty();
    let firewall_command = format!(
        r#"netsh advfirewall firewall add rule name="IslandBridge LAN (TCP {port})" dir=in action=allow protocol=TCP localport={port} profile=private,public"#
    );

    let recommended_hint = if vpn_detected {
        Some(format!(
            "VPN adapter detected ({}). Enable LAN bypass / split tunneling for local traffic, or connect over Windows Mobile Hotspot using the direct IP.",
            vpn_interfaces.join(", ")
        ))
    } else if host_candidates.is_empty() {
        Some("No non-internal LAN IPv4 address found. Connect to Wi-Fi, Ethernet, or enable Windows Mobile Hotspot.".to_string())
    } else {
        None
    };

    NetworkDiagnostics {
        host_candidates,
        vpn_detected,
        vpn_interfaces,
        firewall_command,
        recommended_hint,
    }
}
