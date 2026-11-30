import { Module } from '@nestjs/common';
import { MediaCleanupSweeper } from './media-cleanup.sweeper';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

/** `StorageService` comes from the global StorageModule (Cloudinary or S3). */
@Module({
  controllers: [MediaController],
  providers: [MediaService, MediaCleanupSweeper],
  exports: [MediaService],
})
export class MediaModule {}
