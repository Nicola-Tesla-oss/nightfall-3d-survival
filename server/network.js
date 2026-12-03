import os from 'node:os';

const PRIVATE_PREFIXES = ['192.168.', '10.', '172.16.', '172.17.', '172.18.', '172.19.', '172.2', '172.30.', '172.31.'];
const VIRTUAL_IFACE_PATTERN = /^(docker|br-|veth|virbr|lo|tailscale|utun|tun|wg)/i;

/**
 * Detects the best non-internal IPv4 LAN address for local iPad/smartphone QR pairing.
 */
export function getLanIpAddress() {
  const ifaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      let score = 0;
      if (!VIRTUAL_IFACE_PATTERN.test(name)) score += 100;
      if (/^(en|eth|wlan|wi-?fi|wlp|enp)/i.test(name)) score += 50;
      if (info.address.startsWith('192.168.')) score += 40;
      else if (info.address.startsWith('10.')) score += 30;
      else if (PRIVATE_PREFIXES.some((p) => info.address.startsWith(p))) score += 20;
      candidates.push({ address: info.address, score, name });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address || '127.0.0.1';
}

function isLocalHostname(hostname) {
  const clean = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return (
    clean === 'localhost' ||
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean === '0.0.0.0'
  );
}

/**
 * Resolves the externally reachable base URL for QR codes, supporting:
 * 1. Explicit PUBLIC_URL environment variable (highest priority for public hosting)
 * 2. Reverse proxy headers (X-Forwarded-Proto / X-Forwarded-Host via Express trust proxy)
 * 3. Automatic LAN IP substitution when accessed via localhost / 127.0.0.1
 */
export function resolvePublicBaseUrl(req) {
  const envPublicUrl = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const lanIp = getLanIpAddress();

  if (envPublicUrl) {
    return {
      baseUrl: envPublicUrl,
      lanIp,
      mode: 'public_url',
    };
  }

  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim();

  const proto = forwardedProto || req.protocol || 'http';
  const rawHost = forwardedHost || req.get('host') || `localhost:${process.env.PORT || 3000}`;

  // Split host and optional port safely (handles IPv6 brackets)
  let hostname = rawHost;
  let port = '';
  if (rawHost.startsWith('[')) {
    const endBracket = rawHost.indexOf(']');
    hostname = rawHost.slice(0, endBracket + 1);
    const rest = rawHost.slice(endBracket + 1);
    if (rest.startsWith(':')) port = rest.slice(1);
  } else {
    const colonIdx = rawHost.lastIndexOf(':');
    if (colonIdx !== -1) {
      hostname = rawHost.slice(0, colonIdx);
      port = rawHost.slice(colonIdx + 1);
    }
  }

  if (isLocalHostname(hostname) && lanIp && !isLocalHostname(lanIp)) {
    const portSuffix = port ? `:${port}` : '';
    return {
      baseUrl: `${proto}://${lanIp}${portSuffix}`,
      lanIp,
      mode: 'lan_auto',
    };
  }

  return {
    baseUrl: `${proto}://${rawHost}`,
    lanIp,
    mode: forwardedHost || forwardedProto ? 'reverse_proxy' : 'direct',
  };
}
