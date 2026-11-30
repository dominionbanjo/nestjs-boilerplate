import { Global, Module } from '@nestjs/common';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { CloudinaryDriver } from './cloudinary.driver';
import { S3Driver } from './s3.driver';
import { StorageService } from './storage.service';

/**
 * Global because every upload path needs it (media, avatars, future documents).
 * `StorageService` picks Cloudinary or S3 from STORAGE_PROVIDER.
 */
@Global()
@Module({
  imports: [CloudinaryModule],
  providers: [CloudinaryDriver, S3Driver, StorageService],
  exports: [StorageService],
})
export class StorageModule {}
