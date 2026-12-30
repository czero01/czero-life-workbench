import crypto from 'node:crypto';

/**
 * Official C-Zero Workbench Ed25519 Release Verification Public Key.
 *
 * Security model:
 * - Only the public key lives in the repository (`core/updater/crypto.ts`).
 * - The corresponding Ed25519 private key MUST stay exclusively on the maintainer's
 *   local release machine (`~/.czero/release-signing-key.pem`, `0600`) and NEVER on the
 *   cloud server or in Git. Even if CDN/API storage were ever compromised, tampered
 *   archives cannot pass signature verification on user machines.
 * - For local self-hosted testing or automated integration tests, an explicit override
 *   public key can be passed via `CZERO_UPDATER_PUBLIC_KEY` or `UpdaterManagerOptions`.
 */
export const DEFAULT_OFFICIAL_RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA5CBR+44Bp8p7ziyFqXil40r+zQooeo8dbJQpSDHNBxc=
-----END PUBLIC KEY-----`;

export interface ReleaseSignatureInput {
  version: string;
  sha256: string;
  fileSize: number;
  minNodeVersion: string;
  dependenciesHash: string;
}

export interface PluginSignatureInput {
  id: string;
  version: string;
  sha256: string;
  fileSize: number;
  minWorkbenchVersion: string;
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function computeDependenciesHash(packageJsonRaw: string | Record<string, unknown>): string {
  const pkg =
    typeof packageJsonRaw === 'string'
      ? (JSON.parse(packageJsonRaw) as Record<string, unknown>)
      : packageJsonRaw;
  const deps =
    pkg.dependencies && typeof pkg.dependencies === 'object' && !Array.isArray(pkg.dependencies)
      ? (pkg.dependencies as Record<string, unknown>)
      : {};
  const sortedEntries = Object.keys(deps)
    .sort()
    .map((k) => `${k}:${String(deps[k] ?? '')}`);
  const enginesNode =
    pkg.engines && typeof pkg.engines === 'object' && !Array.isArray(pkg.engines)
      ? String((pkg.engines as Record<string, unknown>).node ?? '')
      : '';
  return sha256Hex(`engines.node=${enginesNode}\n${sortedEntries.join('\n')}`).slice(0, 32);
}

export function buildCanonicalReleaseSigningPayload(input: ReleaseSignatureInput): Buffer {
  const normalizedVersion = input.version.trim().replace(/^v/, '');
  const normalizedMinNode = input.minNodeVersion.trim().replace(/^v/, '');
  const canonical = [
    'czero-release-v1',
    `version=${normalizedVersion}`,
    `sha256=${input.sha256.trim().toLowerCase()}`,
    `fileSize=${input.fileSize}`,
    `minNodeVersion=${normalizedMinNode}`,
    `dependenciesHash=${input.dependenciesHash.trim()}`
  ].join('\n');
  return Buffer.from(canonical, 'utf-8');
}

export function buildCanonicalPluginSigningPayload(input: PluginSignatureInput): Buffer {
  const normalizedVersion = input.version.trim().replace(/^v/, '');
  const normalizedMinWb = input.minWorkbenchVersion.trim().replace(/^v/, '');
  const canonical = [
    'czero-plugin-v1',
    `id=${input.id.trim().toLowerCase()}`,
    `version=${normalizedVersion}`,
    `sha256=${input.sha256.trim().toLowerCase()}`,
    `fileSize=${input.fileSize}`,
    `minWorkbenchVersion=${normalizedMinWb}`
  ].join('\n');
  return Buffer.from(canonical, 'utf-8');
}

export function generateReleaseSigningKeyPair(): {
  publicKeyPem: string;
  privateKeyPem: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  return {
    publicKeyPem: publicKey.trim(),
    privateKeyPem: privateKey.trim()
  };
}

export function derivePublicKeyPemFromPrivateKey(privateKeyPem: string): string {
  const priv = crypto.createPrivateKey(privateKeyPem);
  const pub = crypto.createPublicKey(priv);
  return pub.export({ type: 'spki', format: 'pem' }).toString().trim();
}

export function signReleaseArtifact(
  input: ReleaseSignatureInput,
  privateKeyPem: string
): string {
  const payload = buildCanonicalReleaseSigningPayload(input);
  const privKey = crypto.createPrivateKey(privateKeyPem);
  return crypto.sign(null, payload, privKey).toString('base64');
}

export function verifyReleaseArtifactSignature(
  input: ReleaseSignatureInput,
  signatureBase64: string,
  publicKeyPem?: string
): boolean {
  try {
    const resolvedKey = resolveVerificationPublicKeyPem(publicKeyPem);
    const payload = buildCanonicalReleaseSigningPayload(input);
    const pubKey = crypto.createPublicKey(resolvedKey);
    const sigBuf = Buffer.from(signatureBase64.trim(), 'base64');
    if (sigBuf.length !== 64) return false;
    return crypto.verify(null, payload, pubKey, sigBuf);
  } catch {
    return false;
  }
}

export function signPluginArtifact(
  input: PluginSignatureInput,
  privateKeyPem: string
): string {
  const payload = buildCanonicalPluginSigningPayload(input);
  const privKey = crypto.createPrivateKey(privateKeyPem);
  return crypto.sign(null, payload, privKey).toString('base64');
}

export function verifyPluginArtifactSignature(
  input: PluginSignatureInput,
  signatureBase64: string,
  publicKeyPem?: string
): boolean {
  try {
    const resolvedKey = resolveVerificationPublicKeyPem(publicKeyPem);
    const payload = buildCanonicalPluginSigningPayload(input);
    const pubKey = crypto.createPublicKey(resolvedKey);
    const sigBuf = Buffer.from(signatureBase64.trim(), 'base64');
    if (sigBuf.length !== 64) return false;
    return crypto.verify(null, payload, pubKey, sigBuf);
  } catch {
    return false;
  }
}

export function resolveVerificationPublicKeyPem(explicitPublicKeyPem?: string): string {
  const candidate =
    explicitPublicKeyPem?.trim() ||
    process.env.CZERO_UPDATER_PUBLIC_KEY?.trim() ||
    DEFAULT_OFFICIAL_RELEASE_PUBLIC_KEY_PEM;
  return candidate.replace(/\\n/g, '\n');
}
