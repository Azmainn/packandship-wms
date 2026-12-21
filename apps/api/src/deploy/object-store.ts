import { createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

/** Where backups go: a private bucket on R2 (production), MinIO (local) or memory (tests). */
export interface ObjectStore {
  put(key: string, filePath: string, size: number, signal?: AbortSignal): Promise<void>;
  get(key: string, signal?: AbortSignal): Promise<Readable>;
}

export interface S3StoreOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * S3 API store. R2 and MinIO both speak it; path style keeps MinIO happy. One PUT,
 * so a backup tops out at 5 GB; switch to a multipart upload well before that.
 */
export class S3ObjectStore implements ObjectStore {
  private readonly client: S3Client;

  constructor(
    private readonly options: S3StoreOptions,
    client?: S3Client,
  ) {
    this.client =
      client ??
      new S3Client({
        endpoint: options.endpoint,
        region: options.region,
        forcePathStyle: true,
        credentials: {
          accessKeyId: options.accessKeyId,
          secretAccessKey: options.secretAccessKey,
        },
      });
  }

  async put(key: string, filePath: string, size: number, signal?: AbortSignal): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        Body: createReadStream(filePath),
        ContentLength: size,
        ContentType: "application/octet-stream",
      }),
      signal ? { abortSignal: signal } : {},
    );
  }

  async get(key: string, signal?: AbortSignal): Promise<Readable> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
      signal ? { abortSignal: signal } : {},
    );
    if (!res.Body) throw new Error(`backup ${key} has no body`);
    return res.Body as Readable;
  }
}
