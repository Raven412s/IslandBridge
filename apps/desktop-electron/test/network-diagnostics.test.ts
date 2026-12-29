import type os from 'node:os';
import { DEFAULT_PORT } from '@islandbridge/shared';
import { describe, expect, it } from 'vitest';
import { getNetworkDiagnostics } from '../src/main/network-diagnostics';

function ipv4(address: string, internal = false): os.NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal,
    cidr: `${address}/24`,
  };
}

function ipv6(address: string, internal = false): os.NetworkInterfaceInfo {
  return {
    address,
    netmask: 'ffff:ffff:ffff:ffff::',
    family: 'IPv6',
    mac: '00:00:00:00:00:00',
    internal,
    cidr: `${address}/64`,
    scopeid: 0,
  };
}

describe('getNetworkDiagnostics', () => {
  it('extracts non-internal IPv4 addresses and excludes link-local 169.254.*', () => {
    const diag = getNetworkDiagnostics(DEFAULT_PORT, {
      Loopback: [ipv4('127.0.0.1', true)],
      'Wi-Fi': [ipv4('192.168.1.42'), ipv6('fe80::1')],
      Ethernet: [ipv4('169.254.12.34'), ipv4('192.168.137.1')],
    });

    expect(diag.hostCandidates).toEqual(['192.168.1.42', '192.168.137.1']);
    expect(diag.vpnDetected).toBe(false);
    expect(diag.vpnInterfaces).toEqual([]);
    expect(diag.firewallCommand).toContain('profile=private,public');
    expect(diag.firewallCommand).toContain(`localport=${DEFAULT_PORT}`);
    expect(diag.firewallCommand.toLowerCase()).not.toContain('state off');
  });

  it.each([
    'WireGuard Tunnel',
    'tun0',
    'TAP-Windows',
    'Tailscale',
  ])('flags %s as a VPN interface and provides an actionable hint', (adapterName) => {
    const diag = getNetworkDiagnostics(DEFAULT_PORT, {
      'Wi-Fi': [ipv4('192.168.1.10')],
      [adapterName]: [ipv4('10.8.0.2')],
    });

    expect(diag.vpnDetected).toBe(true);
    expect(diag.vpnInterfaces).toContain(adapterName);
    expect(diag.recommendedHint).toBeTruthy();
    expect(diag.recommendedHint?.toLowerCase()).toMatch(/lan bypass|split tunnel|hotspot|direct ip/);
    expect(diag.firewallCommand).toContain('profile=private,public');
    expect(diag.firewallCommand).toContain('localport=47821');
    expect(diag.firewallCommand.toLowerCase()).not.toContain('state off');
  });
});
