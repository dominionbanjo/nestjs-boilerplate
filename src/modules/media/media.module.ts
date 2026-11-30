import { Module } from '@nestjs/common';
import { CloudinaryModule } from '../../common/cloudinary/cloudinary.module';
import { MediaCleanupSweeper } from './media-cleanup.sweeper';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({
  imports: [CloudinaryModule],
  controllers: [MediaController],
  providers: [MediaService, MediaCleanupSweeper],
  exports: [MediaService],
})
export class MediaModule {}
