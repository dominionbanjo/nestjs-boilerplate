import { Global, Module } from '@nestjs/common';
import { StorageQuotaService } from './storage-quota.service';

/** Global because every upload path (media, avatars, future documents) needs it. */
@Global()
@Module({
  providers: [StorageQuotaService],
  exports: [StorageQuotaService],
})
export class StorageQuotaModule {}
