import dgram from 'node:dgram';
import { DISCOVERY_UDP_PORT, PROTOCOL_VERSION } from '@islandbridge/shared';
import Bonjour, { type Service } from 'bonjour-service';

const DISCOVER_QUERY = 'ISLANDBRIDGE_DISCOVER_V1';
const BEACON_TYPE = 'ISLANDBRIDGE_BEACON_V1';
const MAX_DISCOVER_PACKET_BYTES = 64;

export interface DiscoveryInfo {
  port: number;
  laptopName: string;
  fingerprintSha256: string;
}

export interface DiscoveryServiceOptions {
  udpPort?: number;
  enableMdns?: boolean;
}

export class DiscoveryService {
  private readonly udpPort: number;
  private readonly enableMdns: boolean;
  private bonjour: Bonjour | null = null;
  private service: Service | null = null;
  private udpSocket: dgram.Socket | null = null;

  constructor(options: DiscoveryServiceOptions = {}) {
    this.udpPort = options.udpPort ?? DISCOVERY_UDP_PORT;
    this.enableMdns = options.enableMdns ?? true;
  }

  start(info: DiscoveryInfo): void {
    this.stop();

    if (this.enableMdns) {
      try {
        const bonjour = new Bonjour(undefined, () => {
          // Swallow transient multicast errors so UDP beacon fallback remains active.
        });
        this.bonjour = bonjour;
        const service = bonjour.publish({
          name: `${info.laptopName} (IslandBridge)`,
          type: 'islandbridge',
          protocol: 'tcp',
          port: info.port,
          txt: {
            v: String(PROTOCOL_VERSION),
            name: info.laptopName,
            fp: info.fingerprintSha256,
            port: String(info.port),
          },
        });
        service.on('error', () => {
          // Ignore transient publish errors.
        });
        this.service = service;
      } catch {
        this.service = null;
        this.bonjour = null;
      }
    }

    try {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const beaconPayload = Buffer.from(
        JSON.stringify({
          type: BEACON_TYPE,
          laptopName: info.laptopName,
          port: info.port,
          fingerprintSha256: info.fingerprintSha256,
          protocolVersion: PROTOCOL_VERSION,
        }),
        'utf8',
      );

      socket.on('message', (msg, rinfo) => {
        if (msg.length > MAX_DISCOVER_PACKET_BYTES) {
          return;
        }
        if (msg.toString('utf8').trim() !== DISCOVER_QUERY) {
          return;
        }
        socket.send(beaconPayload, rinfo.port, rinfo.address, () => {
          // Ignore send failures to unreachable peers.
        });
      });

      socket.on('error', () => {
        // Ignore bind/runtime errors (e.g. EADDRINUSE) so the LAN server continues running.
      });

      socket.bind(this.udpPort, '0.0.0.0');
      socket.unref();
      this.udpSocket = socket;
    } catch {
      this.udpSocket = null;
    }
  }

  stop(): void {
    const service = this.service;
    const bonjour = this.bonjour;
    const socket = this.udpSocket;

    this.service = null;
    this.bonjour = null;
    this.udpSocket = null;

    if (service !== null) {
      try {
        service.stop();
      } catch {
        // Already stopped.
      }
    }

    if (bonjour !== null) {
      try {
        bonjour.unpublishAll(() => {
          try {
            bonjour.destroy();
          } catch {
            // Already destroyed.
          }
        });
      } catch {
        try {
          bonjour.destroy();
        } catch {
          // Already destroyed.
        }
      }
    }

    if (socket !== null) {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
  }
}
