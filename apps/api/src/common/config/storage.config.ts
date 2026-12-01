export interface StorageConfig {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  /** Public base URL for stored files, without a trailing slash; null when none is configured. */
  publicBaseUrl: string | null;
}

type Env = Record<string, string | undefined>;

function read(env: Env, ...keys: string[]): string {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return '';
}

/**
 * Any S3-compatible store (AWS S3, Cloudflare R2, MinIO, Backblaze, ...). `STORAGE_*` is canonical;
 * the legacy `R2_*` names keep working so existing deployments do not need new secrets.
 */
export function readStorageConfig(env: Env = process.env): StorageConfig {
  const accountId = read(env, 'STORAGE_ACCOUNT_ID', 'R2_ACCOUNT_ID');
  const explicitEndpoint = read(env, 'STORAGE_ENDPOINT');
  const endpoint =
    explicitEndpoint || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const publicDomain = read(
    env,
    'STORAGE_PUBLIC_BASE_URL',
    'STORAGE_CUSTOM_DOMAIN',
    'R2_CUSTOM_DOMAIN',
  );
  const publicId = read(env, 'STORAGE_PUBLIC_ID', 'R2_PUBLIC_ID');
  let publicBaseUrl: string | null = null;
  if (publicDomain) {
    publicBaseUrl = /^https?:\/\//.test(publicDomain) ? publicDomain : `https://${publicDomain}`;
    publicBaseUrl = publicBaseUrl.replace(/\/+$/, '');
  } else if (publicId) {
    publicBaseUrl = `https://pub-${publicId}.r2.dev`;
  }
  return {
    endpoint,
    region: read(env, 'STORAGE_REGION') || 'auto',
    accessKeyId: read(env, 'STORAGE_ACCESS_KEY_ID', 'R2_ACCESS_KEY_ID'),
    secretAccessKey: read(env, 'STORAGE_SECRET_ACCESS_KEY', 'R2_SECRET_ACCESS_KEY'),
    bucketName: read(env, 'STORAGE_BUCKET_NAME', 'R2_BUCKET_NAME'),
    publicBaseUrl,
  };
}

/** Names of the required settings that are missing, using the canonical `STORAGE_*` names. */
export function missingStorageSettings(env: Env = process.env): string[] {
  const config = readStorageConfig(env);
  const missing: string[] = [];
  if (!config.endpoint) missing.push('STORAGE_ENDPOINT');
  if (!config.accessKeyId) missing.push('STORAGE_ACCESS_KEY_ID');
  if (!config.secretAccessKey) missing.push('STORAGE_SECRET_ACCESS_KEY');
  if (!config.bucketName) missing.push('STORAGE_BUCKET_NAME');
  return missing;
}
