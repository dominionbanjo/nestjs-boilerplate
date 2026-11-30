import type { ConfigService } from '@nestjs/config';
import { S3Driver } from './s3.driver';

function config(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

describe('S3Driver', () => {
  it('is configured when a bucket is present and builds a stable private ref', () => {
    const driver = new S3Driver(
      config({ S3_BUCKET: 'uploads', S3_REGION: 'eu-west-1' }),
    );
    expect(driver.provider).toBe('s3');
    expect(driver.configured).toBe(true);
    expect(
      driver.buildRef({
        publicId: 'assets/ab/123.pdf',
        resourceType: 'raw',
        deliveryType: 'authenticated',
      }),
    ).toBe('https://uploads.s3.eu-west-1.amazonaws.com/assets/ab/123.pdf');
  });

  it('uses a custom endpoint in path-style form (R2 / MinIO)', () => {
    const driver = new S3Driver(
      config({
        S3_BUCKET: 'uploads',
        S3_ENDPOINT: 'https://minio.local:9000/',
      }),
    );
    expect(
      driver.buildRef({
        publicId: 'assets/ab/123.png',
        resourceType: 'image',
        deliveryType: 'authenticated',
      }),
    ).toBe('https://minio.local:9000/uploads/assets/ab/123.png');
  });

  it('reports not configured without a bucket', () => {
    const driver = new S3Driver(config({}));
    expect(driver.configured).toBe(false);
  });
});
