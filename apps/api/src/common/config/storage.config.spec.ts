import { missingStorageSettings, readStorageConfig } from './storage.config';

describe('storage.config', () => {
  it('reads the canonical STORAGE_* settings', () => {
    const config = readStorageConfig({
      STORAGE_ENDPOINT: 'https://s3.example.com',
      STORAGE_REGION: 'eu-west-1',
      STORAGE_ACCESS_KEY_ID: 'id',
      STORAGE_SECRET_ACCESS_KEY: 'secret',
      STORAGE_BUCKET_NAME: 'bucket',
      STORAGE_PUBLIC_BASE_URL: 'cdn.example.com/',
    });
    expect(config).toMatchObject({
      endpoint: 'https://s3.example.com',
      region: 'eu-west-1',
      bucketName: 'bucket',
      publicBaseUrl: 'https://cdn.example.com',
    });
  });

  it('keeps legacy R2_* deployments working and derives the R2 endpoint', () => {
    const env = {
      R2_ACCOUNT_ID: 'acct',
      R2_ACCESS_KEY_ID: 'id',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_BUCKET_NAME: 'bucket',
      R2_PUBLIC_ID: 'abc',
    };
    expect(readStorageConfig(env)).toMatchObject({
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      region: 'auto',
      publicBaseUrl: 'https://pub-abc.r2.dev',
    });
    expect(missingStorageSettings(env)).toEqual([]);
  });

  it('prefers STORAGE_* over R2_* and reports what is missing', () => {
    expect(
      readStorageConfig({ STORAGE_BUCKET_NAME: 'new', R2_BUCKET_NAME: 'old' }).bucketName,
    ).toBe('new');
    expect(missingStorageSettings({})).toEqual([
      'STORAGE_ENDPOINT',
      'STORAGE_ACCESS_KEY_ID',
      'STORAGE_SECRET_ACCESS_KEY',
      'STORAGE_BUCKET_NAME',
    ]);
  });
});
