import { getStore } from '@netlify/blobs';
import { Injectable, StreamableFile, NotFoundException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { mkdir, writeFile, unlink, readFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { resolve, extname } from 'node:path';
import { DatabaseService } from '../../database/database.service.js';
import { check, uuid } from './access.js';
const MiB = 1024 * 1024;
export const upload = (photo = false) =>
  FileInterceptor('file', {
    limits: {
      fileSize: (photo ? 2 : 10) * MiB,
      files: 1,
      fields: 20,
      fieldSize: 65536,
    },
  });
export interface Upload {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}
const types: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
export function validateFile(file: Upload, photo: boolean) {
  check(
    file?.buffer?.length && file.buffer.length <= (photo ? 2 : 10) * MiB,
    'Missing or oversized file.',
  );
  const { originalname: name, mimetype: mime, buffer: b } = file;
  const ext = extname(name).slice(1).toLowerCase();
  check(
    name.length <= 200 &&
      !/[\\/]/.test(name) &&
      Object.hasOwn(types, ext) &&
      types[ext] === mime &&
      (!photo || mime.startsWith('image/')),
    'Unsupported file name or type.',
  );
  const starts = (hex: string) =>
    b.subarray(0, hex.length / 2).toString('hex') === hex;
  let valid: boolean;
  if (ext === 'png')
    valid =
      starts('89504e470d0a1a0a') && b.includes('IHDR') && b.includes('IEND');
  else if (mime === 'image/jpeg')
    valid = starts('ffd8ff') && b.includes(Buffer.from('ffd9', 'hex'), 3);
  else if (ext === 'pdf') valid = starts('255044462d') && b.includes('%%EOF');
  else
    valid =
      starts('504b0304') &&
      b.includes('PK\x05\x06') &&
      b.includes('[Content_Types].xml') &&
      b.includes(ext === 'docx' ? 'word/document.xml' : 'xl/workbook.xml') &&
      !b.includes('vbaProject.bin');
  check(valid, 'File content does not match its type.');
  return { filename: name, mime, size: b.length };
}
function path(tenant: string, id: string) {
  return resolve(
    process.env.PRIVATE_STORAGE_DIR || '.private',
    uuid(tenant),
    uuid(id),
  );
}
@Injectable()
export class Storage {
  constructor(private db: DatabaseService) {}
  private blobStore() {
    return getStore({ name: 'humora-private', consistency: 'strong' });
  }
  async save<T>(
    tenant: string,
    file: Upload,
    photo: boolean,
    commit: (meta: {
      id: string;
      filename: string;
      mime: string;
      size: number;
    }) => Promise<T>,
  ) {
    const meta = validateFile(file, photo),
      id = randomUUID(),
      target = path(tenant, id);
    const store =
      process.env.PRIVATE_STORAGE_DRIVER === 'netlify'
        ? this.blobStore()
        : undefined;
    const key = `${uuid(tenant)}/${uuid(id)}`;
    if (store) {
      const result = await store.set(key, Uint8Array.from(file.buffer).buffer, {
        onlyIfNew: true,
      });
      if (!result.modified) throw new Error('File already exists.');
    } else {
      await mkdir(resolve(target, '..'), { recursive: true, mode: 0o700 });
      await writeFile(target, file.buffer, { flag: 'wx', mode: 0o600 });
    }
    try {
      return await commit({ ...meta, id });
    } catch (error) {
      // An interrupted commit can have an uncertain outcome. Keep the file if the database is offline.
      const referenced = await this.db
        .withTenant(tenant, (tx) =>
          photo
            ? Promise.all([
                tx.employee.count({ where: { tenantId: tenant, photoId: id } }),
                tx.payslipBranding.count({
                  where: { tenantId: tenant, logoId: id },
                }),
              ]).then((counts) => counts.reduce((a, b) => a + b, 0))
            : Promise.all([
                tx.documentVersion.count({ where: { tenantId: tenant, id } }),
                tx.leaveApplication.count({
                  where: { tenantId: tenant, fileId: id },
                }),
                tx.payslip.count({ where: { tenantId: tenant, fileId: id } }),
              ]).then((counts) => counts.reduce((a, b) => a + b, 0)),
        )
        .catch(() => 1);
      if (!referenced) {
        if (store) await store.delete(key);
        else await unlink(target);
      }
      throw error;
    }
  }
  async read(tenant: string, id: string) {
    if (process.env.PRIVATE_STORAGE_DRIVER === 'netlify') {
      const bytes = await this.blobStore().get(`${uuid(tenant)}/${uuid(id)}`, {
        type: 'arrayBuffer',
      });
      if (!bytes) throw new NotFoundException('File unavailable.');
      return Buffer.from(bytes);
    }
    return readFile(path(tenant, id)).catch(() => {
      throw new NotFoundException('File unavailable.');
    });
  }
  async open(
    tenant: string,
    id: string,
    mime: string,
    filename: string,
    preview: boolean,
    expectedDigest?: string,
  ) {
    check(
      !preview || ['image/jpeg', 'image/png', 'application/pdf'].includes(mime),
      'Preview unavailable.',
    );
    const bytes = await this.read(tenant, id);
    check(
      !expectedDigest ||
        createHash('sha256').update(bytes).digest('hex') === expectedDigest,
      'File integrity check failed.',
    );
    return new StreamableFile(bytes, {
      type: mime,
      disposition:
        (preview ? 'inline' : 'attachment') +
        "; filename*=UTF-8''" +
        encodeURIComponent(filename),
    });
  }
}
