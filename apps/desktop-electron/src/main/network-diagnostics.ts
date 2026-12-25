import os from 'node:os';
import type { NetworkDiagnostics } from '@islandbridge/shared';

const VPN_SUBSTRING_PATTERN =
  /wireguard|wintun|tailscale|zerotier|proton|nordlynx|mullvad|openvpn|vpn/i;
const VPN_TOKEN_PATTERN = /(^|[^a-z0-9])(tun\d*|tap\d*|wg\d*|ppp\d*)([^a-z0-9]|$)/i;

function isVpnInterfaceName(name: string): boolean {
  return VPN_SUBSTRING_PATTERN.test(name) || VPN_TOKEN_PATTERN.test(name);
}

function isIpv4(info: os.NetworkInterfaceInfo): boolean {
  // Older Node typings use 'IPv4' while runtime has returned 4 in some Node releases.
  return info.family === 'IPv4' || (info.family as unknown) === 4;
}

export function getNetworkDiagnostics(
  port: number,
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): NetworkDiagnostics {
  const hostCandidates: string[] = [];
  const seenHosts = new Set<string>();
  const vpnInterfaces: string[] = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries || entries.length === 0) {
      continue;
    }

    let hasNonInternal = false;
    for (const info of entries) {
      if (info.internal) {
        continue;
      }
      hasNonInternal = true;
      if (isIpv4(info) && !info.address.startsWith('169.254.')) {
        if (!seenHosts.has(info.address)) {
          seenHosts.add(info.address);
          hostCandidates.push(info.address);
        }
      }
    }

    if (hasNonInternal && isVpnInterfaceName(name)) {
      vpnInterfaces.push(name);
    }
  }

  const vpnDetected = vpnInterfaces.length > 0;
  const firewallCommand = `netsh advfirewall firewall add rule name="IslandBridge LAN (TCP ${port})" dir=in action=allow protocol=TCP localport=${port} profile=private,public`;

  let recommendedHint: string | null = null;
  if (vpnDetected) {
    recommendedHint = `VPN adapter detected (${vpnInterfaces.join(', ')}). Enable LAN bypass / split tunneling for local traffic, or connect over Windows Mobile Hotspot using the direct IP.`;
  } else if (hostCandidates.length === 0) {
    recommendedHint =
      'No non-internal LAN IPv4 address found. Connect to Wi-Fi, Ethernet, or enable Windows Mobile Hotspot.';
  }

  return {
    hostCandidates,
    vpnDetected,
    vpnInterfaces,
    firewallCommand,
    recommendedHint,
  };
}
