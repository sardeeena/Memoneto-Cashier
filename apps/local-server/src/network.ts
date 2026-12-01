import os from 'node:os';

export type NetworkMode = 'localhost' | 'lan';

export interface ServerNetworkConfig {
  mode: NetworkMode;
  bindHost: string;
  port: number;
  allowedSubnets: string[];
  requireDeviceApproval: boolean;
  lanUrls: Array<{ interfaceName: string; address: string; url: string }>;
}

export function normalizeIp(ip: string | undefined | null): string {
  if (!ip) return '';
  const trimmed = ip.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}

export function isLoopbackIp(ip: string | undefined | null): boolean {
  const norm = normalizeIp(ip);
  return norm === '127.0.0.1' || norm === '::1' || norm === 'localhost' || norm === 'local';
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const oct = Number(part);
    if (oct < 0 || oct > 255) return null;
    num = (num << 8) | oct;
  }
  return num >>> 0;
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  const normIp = normalizeIp(ip);
  const [rangeIp, prefixStr] = cidr.trim().split('/');
  if (!rangeIp) return false;
  const ipNum = ipv4ToInt(normIp);
  const rangeNum = ipv4ToInt(rangeIp);
  if (ipNum === null || rangeNum === null) return false;

  const prefix = prefixStr === undefined ? 32 : Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const mask = (~((1 << (32 - prefix)) - 1)) >>> 0;
  return (ipNum & mask) === (rangeNum & mask);
}

const DEFAULT_PRIVATE_LAN_CIDRS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];

export function isPrivateLanIp(ip: string | undefined | null): boolean {
  const norm = normalizeIp(ip);
  if (!norm) return false;
  return DEFAULT_PRIVATE_LAN_CIDRS.some((cidr) => isIpInCidr(norm, cidr));
}

export function isClientIpAllowed(
  ip: string | undefined | null,
  mode: NetworkMode,
  allowedSubnets: string[] = DEFAULT_PRIVATE_LAN_CIDRS
): boolean {
  const norm = normalizeIp(ip);
  if (!norm) return false;
  if (isLoopbackIp(norm)) return true;
  if (mode === 'localhost') return false;
  return allowedSubnets.some((cidr) => isIpInCidr(norm, cidr));
}

export function isAllowedLanOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  if (origin.startsWith('app://')) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return true;
    }
    return isPrivateLanIp(host);
  } catch {
    return false;
  }
}

export function discoverLanAddresses(port: number): Array<{ interfaceName: string; address: string; url: string }> {
  const nets = os.networkInterfaces();
  const out: Array<{ interfaceName: string; address: string; url: string }> = [];
  for (const [interfaceName, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const info of addrs) {
      if (info.family === 'IPv4' && !info.internal && isPrivateLanIp(info.address)) {
        out.push({
          interfaceName,
          address: info.address,
          url: `http://${info.address}:${port}`,
        });
      }
    }
  }
  return out;
}

export function resolveServerNetworkConfig(env: NodeJS.ProcessEnv = process.env): ServerNetworkConfig {
  const rawMode = (env.MOMENTO_NETWORK_MODE || 'localhost').toLowerCase();
  const mode: NetworkMode = rawMode === 'lan' ? 'lan' : 'localhost';
  const rawPort = Number(env.MOMENTO_LOCAL_SERVER_PORT);
  const port =
    env.MOMENTO_LOCAL_SERVER_PORT !== undefined &&
    Number.isInteger(rawPort) &&
    (rawPort === 0 || (rawPort >= 1024 && rawPort <= 65535))
      ? rawPort
      : 4000;
  const rawHost = env.MOMENTO_LOCAL_SERVER_HOST?.trim();
  const configuredHost =
    rawHost && (isLoopbackIp(rawHost) || /^\d{1,3}(\.\d{1,3}){3}$/.test(rawHost)) ? rawHost : undefined;

  let bindHost = mode === 'lan' ? '0.0.0.0' : '127.0.0.1';
  if (configuredHost) {
    if (mode === 'localhost' && !isLoopbackIp(configuredHost)) {
      throw new Error(
        `Unsafe configuration: MOMENTO_LOCAL_SERVER_HOST=${configuredHost} requires MOMENTO_NETWORK_MODE=lan`
      );
    }
    if (
      configuredHost !== '0.0.0.0' &&
      !isLoopbackIp(configuredHost) &&
      !isPrivateLanIp(configuredHost)
    ) {
      throw new Error(
        `Refusing to bind local server to public IP ${configuredHost}. Only localhost or RFC-1918 LAN interfaces are allowed.`
      );
    }
    bindHost = configuredHost;
  }

  const allowedSubnets = (env.MOMENTO_ALLOWED_SUBNETS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(s));

  return {
    mode,
    bindHost,
    port,
    allowedSubnets: allowedSubnets.length > 0 ? allowedSubnets : DEFAULT_PRIVATE_LAN_CIDRS,
    requireDeviceApproval: env.MOMENTO_REQUIRE_DEVICE_APPROVAL === 'true' || mode === 'lan',
    lanUrls: mode === 'lan' ? discoverLanAddresses(port) : [],
  };
}
