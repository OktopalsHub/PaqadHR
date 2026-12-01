import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type PutObjectCommandInput,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import { missingStorageSettings, readStorageConfig } from '../config/storage.config';
import type { FileUploadLocation } from '../enums/file-upload-location.enum';
import type { FileInfo } from '../interfaces/file-info.interface';
import type { FileUploadOptions } from '../interfaces/file-upload-options.interface';
import type { PresignedUrlOptions } from '../interfaces/presigned-url-options.interface';

@Injectable()
export class ObjectStorageService {
  private readonly logger = new Logger(ObjectStorageService.name);
  private s3Client: S3Client | null = null;
  private readonly bucketName: string;
  private readonly publicUrl: string | null;
  private readonly presignedUrlExpires = 3600;
  constructor() {
    const config = readStorageConfig();
    const missing = missingStorageSettings();
    if (missing.length > 0) {
      throw new BadRequestException(
        `Missing required storage configuration (${missing.join(', ')})`,
      );
    }
    this.bucketName = config.bucketName;
    this.publicUrl = config.publicBaseUrl;
    if (!this.publicUrl) {
      this.logger.warn('No public base URL configured. Public URLs will not be available.');
    }
    this.s3Client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      forcePathStyle: true,
    });
  }
  private getClient(): S3Client {
    if (!this.s3Client) {
      throw new BadRequestException(
        'Object storage is not configured. File storage is unavailable.',
      );
    }
    return this.s3Client;
  }

  private generateFileKey(
    tenantId: string,
    location: FileUploadLocation,
    fileName: string,
  ): string {
    const sanitizedFileName = fileName.replace(/[/\\]/g, '_');
    return `tenants/${tenantId}/${location}/${sanitizedFileName}`;
  }
  async generateUploadUrl(
    options: PresignedUrlOptions,
  ): Promise<{ uploadUrl: string; fileKey: string }> {
    const fileKey = this.generateFileKey(options.tenantId, options.location, options.fileName);
    const commandInput: PutObjectCommandInput = {
      Bucket: this.bucketName,
      Key: fileKey,
      ContentType: options.contentType,
    };
    if (options.contentLength !== undefined) {
      commandInput.ContentLength = options.contentLength;
    }
    if (options.public === true) {
      commandInput.ACL = 'public-read';
    }
    const command = new PutObjectCommand(commandInput);
    try {
      const uploadUrl = await getSignedUrl(this.getClient(), command, {
        expiresIn: options.expiresIn || this.presignedUrlExpires,
      });
      this.logger.debug(`Generated upload URL for key: ${fileKey}`);
      return { uploadUrl, fileKey };
    } catch (error) {
      this.logger.error(`Failed to generate upload URL for key: ${fileKey}`, error);
      throw new BadRequestException('Failed to generate upload URL');
    }
  }
  async generateDownloadUrl(
    fileKey: string,
    expiresIn?: number,
    customFilename?: string,
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucketName,
      Key: fileKey,
      ResponseContentDisposition: customFilename
        ? `attachment; filename="${customFilename}"`
        : undefined,
    });
    try {
      const downloadUrl = await getSignedUrl(this.getClient(), command, {
        expiresIn: expiresIn || this.presignedUrlExpires,
      });
      this.logger.debug(
        `Generated download URL for key: ${fileKey}${customFilename ? ` with filename: ${customFilename}` : ''}`,
      );
      return downloadUrl;
    } catch (error) {
      this.logger.error(`Failed to generate download URL for key: ${fileKey}`, error);
      throw new BadRequestException('Failed to generate download URL');
    }
  }
  getPublicUrl(fileKey: string): string | undefined {
    if (!this.publicUrl) {
      return undefined;
    }
    return `${this.publicUrl}/${fileKey}`;
  }
  async getFileInfo(fileKey: string): Promise<FileInfo | null> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucketName,
        Key: fileKey,
      });
      const response = await this.getClient().send(command);
      const downloadUrl = await this.generateDownloadUrl(fileKey);
      const publicUrl = this.getPublicUrl(fileKey);
      return {
        key: fileKey,
        url: downloadUrl,
        publicUrl,
        size: response.ContentLength,
        contentType: response.ContentType,
        lastModified: response.LastModified,
      };
    } catch (error) {
      if (error.name === 'NotFound') {
        return null;
      }
      this.logger.error(`Failed to get file info for key: ${fileKey}`, error);
      throw new BadRequestException('Failed to get file information');
    }
  }
  async deleteFile(fileKey: string): Promise<void> {
    try {
      const command = new DeleteObjectCommand({
        Bucket: this.bucketName,
        Key: fileKey,
      });
      await this.getClient().send(command);
      this.logger.debug(`Deleted file with key: ${fileKey}`);
    } catch (error) {
      this.logger.error(`Failed to delete file with key: ${fileKey}`, error);
      throw new BadRequestException('Failed to delete file');
    }
  }
  async fileExists(fileKey: string): Promise<boolean> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucketName,
        Key: fileKey,
      });
      await this.getClient().send(command);
      return true;
    } catch (error) {
      if (error.name === 'NotFound') {
        return false;
      }
      this.logger.error(`Failed to check file existence for key: ${fileKey}`, error);
      throw new BadRequestException('Failed to check file existence');
    }
  }
  async uploadFile(options: FileUploadOptions, buffer: Buffer): Promise<FileInfo> {
    const fileKey = this.generateFileKey(options.tenantId, options.location, options.fileName);
    try {
      const command = new PutObjectCommand({
        Bucket: this.bucketName,
        Key: fileKey,
        Body: buffer,
        ContentType: options.contentType,
        Metadata: options.metadata,
        ACL: 'public-read',
      });
      await this.getClient().send(command);
      const downloadUrl = await this.generateDownloadUrl(fileKey);
      const publicUrl = this.getPublicUrl(fileKey);
      this.logger.debug(`Uploaded file with key: ${fileKey}`);
      return {
        key: fileKey,
        url: downloadUrl,
        publicUrl,
        size: buffer.length,
        contentType: options.contentType,
      };
    } catch (error) {
      this.logger.error(`Failed to upload file with key: ${fileKey}`, error);
      throw new BadRequestException('Failed to upload file');
    }
  }
  async listFiles(tenantId: string, location: FileUploadLocation): Promise<FileInfo[]> {
    const prefix = `tenants/${tenantId}/${location}/`;
    try {
      const { ListObjectsV2Command } = await import('@aws-sdk/client-s3');
      const command = new ListObjectsV2Command({
        Bucket: this.bucketName,
        Prefix: prefix,
      });
      const response = await this.getClient().send(command);
      if (!response.Contents) {
        return [];
      }
      const files: FileInfo[] = [];
      for (const object of response.Contents) {
        if (object.Key) {
          const downloadUrl = await this.generateDownloadUrl(object.Key);
          const publicUrl = this.getPublicUrl(object.Key);
          files.push({
            key: object.Key,
            url: downloadUrl,
            publicUrl,
            size: object.Size,
            lastModified: object.LastModified,
          });
        }
      }
      return files;
    } catch (error) {
      this.logger.error(
        `Failed to list files for tenant: ${tenantId}, location: ${location}`,
        error,
      );
      throw new BadRequestException('Failed to list files');
    }
  }
}
