import os from 'node:os';
import QRCode from 'qrcode';

export interface LanInterfaceCandidate {
  name: string;
  address: string;
  netmask: string;
  score: number;
  url: string;
}

export interface LanInfoResult {
  port: number;
  preferredIp: string | null;
  preferredUrl: string | null;
  qrSvg: string | null;
  qrDataUrl: string | null;
  interfaces: LanInterfaceCandidate[];
  fallbackHint: string | null;
  troubleshootingHints: string[];
}

export interface DetectLanInfoOptions {
  networkInterfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}

const VIRTUAL_ADAPTER_REGEX =
  /^(lo|utun|tun|tap|wg|tailscale|docker|br-|veth|vmnet|vboxnet|awdl|llw|anpi)/i;

const DEFAULT_TROUBLESHOOTING_HINTS = [
  '确认手机与电脑连接同一个 Wi-Fi，避开公共或校园网的设备隔离（AP 隔离）模式。',
  '首次启动如系统弹出防火墙询问，请允许 Node / 本地服务接收局域网传入连接。'
];

export function scoreLanIpv4(address: string): number {
  if (address.startsWith('192.168.')) {
    return 100;
  }
  if (address.startsWith('10.')) {
    return 80;
  }
  const match172 = /^172\.(\d+)\./.exec(address);
  if (match172) {
    const secondOctet = Number(match172[1]);
    if (secondOctet >= 16 && secondOctet <= 31) {
      return 60;
    }
  }
  return 20;
}

export function isVirtualOrDisallowedAdapter(name: string): boolean {
  return VIRTUAL_ADAPTER_REGEX.test(name);
}

export async function detectLanInfo(
  boundPort: number,
  options: DetectLanInfoOptions = {}
): Promise<LanInfoResult> {
  const getInterfaces = options.networkInterfaces ?? os.networkInterfaces;
  const rawMap = getInterfaces();
  const candidates: LanInterfaceCandidate[] = [];

  for (const [name, entries] of Object.entries(rawMap)) {
    if (!entries || isVirtualOrDisallowedAdapter(name)) {
      continue;
    }

    for (const info of entries) {
      const family = info.family as string | number;
      if (family !== 'IPv4' && family !== 4) {
        continue;
      }
      if (info.internal) {
        continue;
      }
      if (
        !info.address ||
        info.address.startsWith('127.') ||
        info.address.startsWith('169.254.')
      ) {
        continue;
      }

      candidates.push({
        name,
        address: info.address,
        netmask: info.netmask,
        score: scoreLanIpv4(info.address),
        url: `http://${info.address}:${boundPort}`
      });
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    const nameCmp = a.name.localeCompare(b.name);
    if (nameCmp !== 0) {
      return nameCmp;
    }
    return a.address.localeCompare(b.address);
  });

  const preferred = candidates[0] ?? null;

  if (!preferred) {
    return {
      port: boundPort,
      preferredIp: null,
      preferredUrl: null,
      qrSvg: null,
      qrDataUrl: null,
      interfaces: [],
      fallbackHint: `未检测到物理局域网 IPv4 地址（当前可能未连接 Wi-Fi 或处于隔离网络）。可在当前设备使用 http://127.0.0.1:${boundPort} 访问。`,
      troubleshootingHints: [...DEFAULT_TROUBLESHOOTING_HINTS]
    };
  }

  const [qrSvg, qrDataUrl] = await Promise.all([
    QRCode.toString(preferred.url, { type: 'svg', margin: 1, width: 220 }),
    QRCode.toDataURL(preferred.url, { margin: 1, width: 220 })
  ]);

  return {
    port: boundPort,
    preferredIp: preferred.address,
    preferredUrl: preferred.url,
    qrSvg,
    qrDataUrl,
    interfaces: candidates,
    fallbackHint: null,
    troubleshootingHints: [...DEFAULT_TROUBLESHOOTING_HINTS]
  };
}
