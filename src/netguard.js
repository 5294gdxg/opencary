import dns from 'node:dns/promises';
import net from 'node:net';

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a >= 224)
  );
}

function isPrivateIPv6(ip) {
  const normalized = ip.toLowerCase();
  return (
    normalized === '::1' ||
    normalized.startsWith('fe80:') ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('::ffff:127.') ||
    normalized.startsWith('::ffff:10.') ||
    normalized.startsWith('::ffff:192.168.')
  );
}

export function isPrivateIP(ip) {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) return isPrivateIPv6(ip);
  return true;
}

export async function assertPublicHttpUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('URL 不合法');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('只允许 HTTP/HTTPS URL');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (['localhost', ''].includes(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('禁止访问本机或内网保留域名');
  }
  if (net.isIP(host)) {
    if (isPrivateIP(host)) throw new Error('禁止访问内网、回环或链路本地 IP');
    return url;
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some((r) => isPrivateIP(r.address))) {
    throw new Error('域名解析到内网地址，已阻止访问');
  }
  return url;
}
