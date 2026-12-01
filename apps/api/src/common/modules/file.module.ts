import { Module } from '@nestjs/common';

import { FileUrlService } from '../services/file-url.service';
import { FileService } from '../services/file.service';
import { ObjectStorageService } from '../services/object-storage.service';

@Module({
  providers: [FileService, ObjectStorageService, FileUrlService],
  exports: [FileService, ObjectStorageService, FileUrlService],
})
export class FileModule {}
