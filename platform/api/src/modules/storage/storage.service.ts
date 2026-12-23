import {
  Injectable,
  Logger,
  BadRequestException,
  ServiceUnavailableException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash, randomBytes } from 'crypto';
import { createReadStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { readdir, readFile, stat } from 'fs/promises';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'path';
import type { Readable } from 'stream';
import { sniffFile, SniffedType } from './file-sniff';
import { stripImageMetadata, UnreadableImageError } from './image-metadata';

export type StorageDriver = 'local' | 'r2' | 's3';
export type Visibility = 'public' | 'private';

export interface StoredObject {
  /** Public objects: a permanent URL. Private objects: an opaque `private:` reference (use a signed URL to read). */
  url: string;
  storageKey: string;
  driver: StorageDriver;
  visibility: Visibility;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
}

/** One stored object as the driver reports it (used by the orphan cleanup job). */
export interface StoredObjectInfo {
  visibility: Visibility;
  /** Public media: `media/<name>`. Private documents: `<prefix>/<name>`. */
  storageKey: string;
  /** The object's file name — globally unique for everything this service wrote. */
  name: string;
  sizeBytes: number;
  lastModified: Date;
  driver: StorageDriver;
}

export interface PutFileInput {
  buffer: Buffer;
  originalName: string;
  /** Client-declared type; informational only — the stored type comes from content sniffing. */
  mimeType?: string;
  /** Logical folder, e.g. `visa-documents/<applicationId>`. */
  prefix: string;
}

export const DOCUMENT_TYPES: SniffedType[] = ['pdf', 'jpeg', 'png', 'webp', 'heic', 'tiff'];
export const IMAGE_TYPES: SniffedType[] = ['jpeg', 'png', 'webp', 'gif'];
export const DOCUMENT_MAX_BYTES = 15 * 1024 * 1024;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const PUBLIC_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/**
 * Every object this service writes is named `<epoch ms>-<24 hex chars>.<ext>`.
 * The name is unique across drivers and prefixes, which is what lets the orphan
 * cleanup job decide "is this object referenced anywhere?" by name alone — and
 * it never considers a file whose name does not have this shape.
 */
export const STORED_NAME_PATTERN = /^\d{13}-[0-9a-f]{24}\.[a-z0-9]{2,5}$/;
const PUBLIC_MEDIA_KEY = /^media\/(\d{13}-[0-9a-f]{24}\.[a-z0-9]{2,5})$/;

/**
 * Root directory of the `local` driver. `STORAGE_LOCAL_DIR` (absolute, or
 * relative to the working directory) overrides the default `./uploads`; the
 * static `/uploads` route and the cleanup job use the same resolution.
 */
export function resolveLocalStorageRoot(configured?: string | null): string {
  const raw = configured?.trim();
  if (!raw) return join(process.cwd(), 'uploads');
  return isAbsolute(raw) ? normalize(raw) : resolve(process.cwd(), raw);
}

/**
 * One seam for every binary the platform stores.
 *
 * Drivers:
 *  - `local`: disk under ./uploads (or STORAGE_LOCAL_DIR). Public media are flat
 *    files served at /uploads/<file>; private documents live under
 *    <root>/private and are never served statically. Production use requires a
 *    persistent volume.
 *  - `r2` / `s3`: S3-compatible object storage (Cloudflare R2 via S3_ENDPOINT).
 *    Private documents go to S3_BUCKET (must not be public) and are read through
 *    short-lived presigned URLs; public media go to S3_PUBLIC_BUCKET and are
 *    addressed through S3_PUBLIC_BASE_URL.
 *
 * File types are decided by content (magic bytes), never by the file name or
 * the client-declared MIME type.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private s3?: S3Client;

  constructor(private config: ConfigService) {
    if (this.driver === 'local') {
      mkdirSync(join(this.localRoot, 'private'), { recursive: true });
      if (
        this.config.get('NODE_ENV') === 'production' &&
        this.config.get('STORAGE_LOCAL_PERSISTENT') !== 'true'
      ) {
        this.logger.warn(
          'STORAGE_DRIVER=local in production without a persistent volume — uploads will be lost on redeploy.',
        );
      }
    }
  }

  get driver(): StorageDriver {
    const d = (this.config.get<string>('STORAGE_DRIVER') ?? 'local').toLowerCase();
    return (d === 'r2' || d === 's3' ? d : 'local') as StorageDriver;
  }

  /** Root directory of the local driver (public media at the top level, documents under private/). */
  get localRoot(): string {
    return resolveLocalStorageRoot(this.config.get<string>('STORAGE_LOCAL_DIR'));
  }

  /** Whether the configured driver has everything it needs to run. */
  get status() {
    const missing = this.missingConfig();
    return {
      driver: this.driver,
      configured: missing.length === 0,
      missing,
      ephemeral: this.driver === 'local' && this.config.get('STORAGE_LOCAL_PERSISTENT') !== 'true',
      publicMedia: this.driver === 'local' || !!this.config.get('S3_PUBLIC_BUCKET'),
    };
  }

  private missingConfig(): string[] {
    const need = (keys: string[]) => keys.filter((k) => !this.config.get(k));
    if (this.driver === 'r2') return need(['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']);
    if (this.driver === 's3') return need(['S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']);
    return [];
  }

  private requireReady() {
    const missing = this.missingConfig();
    if (missing.length) {
      throw new ServiceUnavailableException(`File storage is not configured. Missing: ${missing.join(', ')}`);
    }
  }

  private client(): S3Client {
    if (!this.s3) {
      this.s3 = new S3Client({
        region: this.driver === 'r2' ? 'auto' : this.config.get<string>('S3_REGION'),
        endpoint: this.config.get<string>('S3_ENDPOINT') || undefined,
        forcePathStyle: this.driver === 'r2' ? false : this.config.get('S3_FORCE_PATH_STYLE') === 'true',
        credentials: {
          accessKeyId: this.config.get<string>('S3_ACCESS_KEY_ID')!,
          secretAccessKey: this.config.get<string>('S3_SECRET_ACCESS_KEY')!,
        },
        // Without these a hung storage service holds an upload open for ever. Idle time, not total time:
        // a large file on a slow link may take longer as long as it keeps moving.
        requestHandler: { connectionTimeout: 3_000, socketTimeout: 8_000 },
        maxAttempts: 2,
      });
    }
    return this.s3;
  }

  /** A storage call whose failure must reach the caller as "try again later", not as an internal error. */
  private async viaStorage<T>(what: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      const e = err as Error & { code?: string; $metadata?: { httpStatusCode?: number } };
      const reason = [e.name, e.code, e.$metadata?.httpStatusCode].filter(Boolean).join(' ');
      this.logger.error(`File storage is failing (${what}): ${reason}`);
      throw new ServiceUnavailableException({
        code: 'STORAGE_UNAVAILABLE',
        message: 'File storage is not responding, so the file was not saved. Try again in a few minutes.',
      });
    }
  }

  private validate(input: PutFileInput, allowed: SniffedType[], maxBytes: number, label: string) {
    if (!input.buffer?.length) throw new BadRequestException('Uploaded file is empty');
    if (input.buffer.length > maxBytes) {
      throw new BadRequestException(`${label} must be ${maxBytes / 1024 / 1024} MB or smaller`);
    }
    const sniffed = sniffFile(input.buffer);
    if (!sniffed || !allowed.includes(sniffed.type)) {
      throw new BadRequestException(`File content is not an accepted type. Allowed: ${allowed.join(', ')}`);
    }
    return sniffed;
  }

  private static safePrefix(prefix: string) {
    if (typeof prefix !== 'string' || /\.\.|^[/\\]|\\/.test(prefix)) {
      throw new BadRequestException('Invalid storage location');
    }
    const clean = prefix.replace(/[^A-Za-z0-9/_-]/g, '').replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
    if (!clean || clean.split('/').some((s) => s === '' || s === '.' || s === '..')) {
      throw new BadRequestException('Invalid storage location');
    }
    return clean;
  }

  private static newName(ext: string) {
    return `${Date.now()}-${randomBytes(12).toString('hex')}.${ext}`;
  }

  /** Private document (visa, KYC, traveler documents). Never publicly addressable. */
  async put(input: PutFileInput): Promise<StoredObject> {
    this.requireReady();
    const sniffed = this.validate(input, DOCUMENT_TYPES, DOCUMENT_MAX_BYTES, 'Documents');
    const checksum = createHash('sha256').update(input.buffer).digest('hex');
    const key = `${StorageService.safePrefix(input.prefix)}/${StorageService.newName(sniffed.ext)}`;

    if (this.driver === 'local') {
      const full = this.localPath(key);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, input.buffer, { mode: 0o640 });
    } else {
      await this.viaStorage('store a document', () =>
        this.client().send(
          new PutObjectCommand({
            Bucket: this.config.get<string>('S3_BUCKET'),
            Key: key,
            Body: input.buffer,
            ContentType: sniffed.mime,
            ContentDisposition: 'attachment',
            ChecksumSHA256: Buffer.from(checksum, 'hex').toString('base64'),
            Metadata: { sha256: checksum },
          }),
        ),
      );
    }
    return {
      url: `private:${key}`,
      storageKey: key,
      driver: this.driver,
      visibility: 'private',
      mimeType: sniffed.mime,
      sizeBytes: input.buffer.length,
      checksum,
    };
  }

  /** Public media (avatars, post and listing images), without the hidden details a camera adds. */
  async putPublicImage(input: Omit<PutFileInput, 'prefix'>): Promise<StoredObject> {
    this.requireReady();
    const sniffed = this.validate({ ...input, prefix: 'media' }, IMAGE_TYPES, IMAGE_MAX_BYTES, 'Images');
    const buffer = StorageService.withoutMetadata(input.buffer, sniffed.type);
    const checksum = createHash('sha256').update(buffer).digest('hex');
    const name = StorageService.newName(sniffed.ext);

    let url: string;
    if (this.driver === 'local') {
      mkdirSync(this.localRoot, { recursive: true });
      writeFileSync(join(this.localRoot, name), buffer, { mode: 0o644 });
      url = `/uploads/${name}`;
    } else {
      const { bucket, base } = this.publicBucket();
      await this.viaStorage('store an image', () =>
        this.client().send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: `media/${name}`,
            Body: buffer,
            ContentType: sniffed.mime,
            CacheControl: PUBLIC_CACHE_CONTROL,
          }),
        ),
      );
      url = `${base}/media/${name}`;
    }
    return {
      url,
      storageKey: `media/${name}`,
      driver: this.driver,
      visibility: 'public',
      mimeType: sniffed.mime,
      sizeBytes: buffer.length,
      checksum,
    };
  }

  private static withoutMetadata(buffer: Buffer, type: SniffedType): Buffer {
    try {
      return stripImageMetadata(buffer, type);
    } catch (err) {
      if (err instanceof UnreadableImageError) {
        throw new BadRequestException('This image file is damaged. Save it again or choose another one.');
      }
      throw err;
    }
  }

  private publicBucket() {
    const bucket = this.config.get<string>('S3_PUBLIC_BUCKET');
    const base = this.config.get<string>('S3_PUBLIC_BASE_URL')?.replace(/\/+$/, '');
    if (!bucket || !base) {
      throw new ServiceUnavailableException(
        'Public media storage is not configured. Missing: S3_PUBLIC_BUCKET, S3_PUBLIC_BASE_URL',
      );
    }
    return { bucket, base };
  }

  private localPath(key: string) {
    const root = join(this.localRoot, 'private');
    const full = normalize(join(root, key));
    if (!full.startsWith(root + sep)) throw new BadRequestException('Invalid storage key');
    return full;
  }

  /** The bytes of one public media object, for maintenance jobs. Throws when it cannot be read. */
  async readPublicMedia(storageKey: string, driver: StorageDriver = this.driver): Promise<Buffer> {
    if (driver === 'local') return readFile(this.localMediaPath(storageKey));
    const { bucket } = this.publicBucket();
    const object = await this.client().send(new GetObjectCommand({ Bucket: bucket, Key: storageKey }));
    return Buffer.from(await object.Body!.transformToByteArray());
  }

  /**
   * Replaces the content of an existing public media object; its address stays the same. Readers see
   * the old file or the new one, never half of one, also when the process stops in between.
   */
  async replacePublicMedia(storageKey: string, buffer: Buffer, mimeType: string, driver: StorageDriver = this.driver) {
    if (driver === 'local') {
      const full = this.localMediaPath(storageKey);
      // A leading dot: never served and never listed.
      const next = join(this.localRoot, `.${basename(full)}.new`);
      writeFileSync(next, buffer, { mode: 0o644 });
      renameSync(next, full);
      return;
    }
    const { bucket } = this.publicBucket();
    await this.client().send(
      new PutObjectCommand({
        Bucket: bucket, Key: storageKey, Body: buffer, ContentType: mimeType, CacheControl: PUBLIC_CACHE_CONTROL,
      }),
    );
  }

  /** Stores a private document under a key it already has (moving files between places). */
  async putPrivateAt(storageKey: string, buffer: Buffer, mimeType: string): Promise<{ checksum: string }> {
    this.requireReady();
    const full = this.localPath(storageKey);
    const checksum = createHash('sha256').update(buffer).digest('hex');
    if (this.driver === 'local') {
      mkdirSync(dirname(full), { recursive: true });
      const next = join(dirname(full), `.${basename(full)}.new`);
      writeFileSync(next, buffer, { mode: 0o640 });
      renameSync(next, full);
    } else {
      await this.client().send(
        new PutObjectCommand({
          Bucket: this.config.get<string>('S3_BUCKET'), Key: storageKey, Body: buffer, ContentType: mimeType,
          ContentDisposition: 'attachment', ChecksumSHA256: Buffer.from(checksum, 'hex').toString('base64'), Metadata: { sha256: checksum },
        }),
      );
    }
    return { checksum };
  }

  /** `media/<name>` as a top-level file of the local root, also for names older versions gave. */
  private localMediaPath(storageKey: string) {
    const name = storageKey.replace(/^media\//, '');
    if (!name || name !== basename(name) || name.startsWith('.')) throw new BadRequestException('Invalid media key');
    return join(this.localRoot, name);
  }

  /** Short-lived URL for a private object (R2/S3). Local objects use the API's signed route instead. */
  async presignedUrl(
    storageKey: string,
    opts: { filename?: string; expiresInSeconds?: number } = {},
  ): Promise<string> {
    const disposition = `attachment; filename="${(opts.filename ?? 'document').replace(/[^\w.\- ]/g, '_')}"`;
    return getSignedUrl(
      this.client(),
      new GetObjectCommand({
        Bucket: this.config.get<string>('S3_BUCKET'),
        Key: storageKey,
        ResponseContentDisposition: disposition,
      }),
      { expiresIn: Math.min(opts.expiresInSeconds ?? 300, 900) },
    );
  }

  /**
   * False only when storage says the object is absent. Any other failure counts as
   * present, so a storage outage is never reported to anyone as a missing file.
   */
  async objectExists(storageKey: string, driver: StorageDriver): Promise<boolean> {
    if (driver === 'local') return existsSync(this.localPath(storageKey));
    try {
      await this.client().send(new HeadObjectCommand({ Bucket: this.config.get<string>('S3_BUCKET'), Key: storageKey }));
      return true;
    } catch (err: any) {
      if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') return false;
      this.logger.warn(`Could not check a stored object: ${err?.name ?? 'unknown error'}`);
      return true;
    }
  }

  /** Streams a private object stored on local disk. */
  openLocal(storageKey: string): { stream: Readable; size: number } {
    const full = this.localPath(storageKey);
    if (!existsSync(full)) throw new NotFoundException('File not found');
    return { stream: createReadStream(full), size: statSync(full).size };
  }

  /** Best-effort removal of a superseded object; never throws. */
  async remove(storageKey?: string | null, driver: StorageDriver = 'local') {
    if (!storageKey) return;
    try {
      if (driver === 'local') {
        const full = this.localPath(storageKey);
        if (existsSync(full)) unlinkSync(full);
      } else if (driver === this.driver) {
        await this.client().send(
          new DeleteObjectCommand({ Bucket: this.config.get<string>('S3_BUCKET'), Key: storageKey }),
        );
      }
    } catch (err) {
      this.logger.warn(`Could not remove ${storageKey}: ${(err as Error).message}`);
    }
  }

  /**
   * Deletes one public media object (`media/<name>`) written by putPublicImage.
   * Throws when the key is not a media key or the driver fails, so callers can
   * report the failure instead of claiming the file is gone.
   */
  async removePublicMedia(storageKey: string): Promise<void> {
    const m = PUBLIC_MEDIA_KEY.exec(storageKey ?? '');
    if (!m) throw new BadRequestException('Invalid media key');
    if (this.driver === 'local') {
      const full = join(this.localRoot, m[1]);
      if (existsSync(full)) unlinkSync(full);
      return;
    }
    const { bucket } = this.publicBucket();
    await this.client().send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
  }

  /** Deletes an object reported by listObjects(); throws on failure. */
  async deleteObject(obj: Pick<StoredObjectInfo, 'visibility' | 'storageKey'>): Promise<void> {
    if (obj.visibility === 'public') return this.removePublicMedia(obj.storageKey);
    if (this.driver === 'local') {
      const full = this.localPath(obj.storageKey);
      if (existsSync(full)) unlinkSync(full);
      return;
    }
    await this.client().send(
      new DeleteObjectCommand({ Bucket: this.config.get<string>('S3_BUCKET'), Key: obj.storageKey }),
    );
  }

  /**
   * Deletes every private document in a folder such as `kyc/<organization>`, also files no
   * record mentions (uploaded, never submitted). Failures are counted, not thrown.
   */
  async removePrivateFolder(folder: string): Promise<{ removed: number; failed: number }> {
    const prefix = `${StorageService.safePrefix(folder)}/`;
    const found: StoredObjectInfo[] = [];
    if (this.driver === 'local') {
      for await (const o of this.walkLocal(this.localPath(prefix.slice(0, -1)), prefix.slice(0, -1))) found.push(o);
    } else {
      this.requireReady();
      for await (const o of this.listBucket(this.config.get<string>('S3_BUCKET')!, prefix, 'private')) found.push(o);
    }
    const out = { removed: 0, failed: 0 };
    for (const o of found) {
      try {
        await this.deleteObject(o);
        out.removed++;
      } catch (err) {
        out.failed++;
        this.logger.warn(`Could not remove a private document: ${(err as Error).name}`);
      }
    }
    return out;
  }

  /**
   * Every object the configured driver holds: public media first, then private
   * documents. Local: top-level files of the root are public media, files under
   * private/ are documents. S3/R2: the public bucket's `media/` prefix and the
   * whole private bucket.
   */
  async *listObjects(): AsyncGenerator<StoredObjectInfo> {
    if (this.driver === 'local') {
      yield* this.listLocal();
      return;
    }
    this.requireReady();
    const publicBucket = this.config.get<string>('S3_PUBLIC_BUCKET');
    if (publicBucket) yield* this.listBucket(publicBucket, 'media/', 'public');
    yield* this.listBucket(this.config.get<string>('S3_BUCKET')!, undefined, 'private');
  }

  private async *listLocal(): AsyncGenerator<StoredObjectInfo> {
    yield* this.listLocalMedia();
    yield* this.walkLocal(join(this.localRoot, 'private'), '');
  }

  /** Public media on local disk. They are served from there whichever driver is configured now. */
  async *listLocalMedia(): AsyncGenerator<StoredObjectInfo> {
    const root = this.localRoot;
    if (!existsSync(root)) return;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const s = await stat(join(root, entry.name));
      yield {
        visibility: 'public',
        storageKey: `media/${entry.name}`,
        name: entry.name,
        sizeBytes: s.size,
        lastModified: s.mtime,
        driver: 'local',
      };
    }
  }

  private async *walkLocal(dir: string, rel: string): AsyncGenerator<StoredObjectInfo> {
    if (!existsSync(dir)) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      const key = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        yield* this.walkLocal(full, key);
      } else if (entry.isFile()) {
        const s = await stat(full);
        yield {
          visibility: 'private',
          storageKey: key,
          name: entry.name,
          sizeBytes: s.size,
          lastModified: s.mtime,
          driver: 'local',
        };
      }
    }
  }

  private async *listBucket(
    bucket: string,
    prefix: string | undefined,
    visibility: Visibility,
  ): AsyncGenerator<StoredObjectInfo> {
    let token: string | undefined;
    do {
      const page = await this.client().send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const o of page.Contents ?? []) {
        if (!o.Key || o.Key.endsWith('/')) continue;
        yield {
          visibility,
          storageKey: o.Key,
          name: o.Key.slice(o.Key.lastIndexOf('/') + 1),
          sizeBytes: Number(o.Size ?? 0),
          lastModified: o.LastModified ?? new Date(0),
          driver: this.driver,
        };
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
}
