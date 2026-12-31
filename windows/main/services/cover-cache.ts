import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicWriteVerified } from './atomic-file';

const diskLimit = 64 * 1024 * 1024;
const ramLimit = 4 * 1024 * 1024;
const ttl = 24 * 3600 * 1000;
const keyPattern = /^[0-9a-f]{64}\.png$/;

export class CoverCache {
  private readonly directory: string;
  private readonly memory = new Map<string, { bytes: Buffer; expires: number }>();
  private memoryBytes = 0;
  generation = 0;

  constructor(dataDir: string) {
    this.directory = path.join(dataDir, 'cover-cache-v1');
  }

  key(url: string, referer: string, size: number): string {
    return createHash('sha256').update(JSON.stringify([url, referer, size])).digest('hex') + '.png';
  }

  private remember(key: string, bytes: Buffer, expires: number): void {
    this.forget(key);
    this.memory.set(key, { bytes, expires });
    this.memoryBytes += bytes.length;
    while (this.memoryBytes > ramLimit) this.forget(this.memory.keys().next().value!);
  }

  private forget(key: string): void {
    const old = this.memory.get(key);
    if (old) this.memoryBytes -= old.bytes.length;
    this.memory.delete(key);
  }

  get(key: string): Buffer | null {
    if (!keyPattern.test(key)) return null;
    const hit = this.memory.get(key);
    if (hit && hit.expires > Date.now()) {
      this.remember(key, hit.bytes, hit.expires);
      return hit.bytes;
    }
    this.forget(key);
    const file = path.join(this.directory, key);
    try {
      const stat = fs.lstatSync(file);
      const expires = stat.mtimeMs + ttl;
      if (!stat.isFile() || stat.size > ramLimit || expires <= Date.now()) return null;
      const bytes = fs.readFileSync(file);
      try { fs.utimesSync(file, new Date(), stat.mtime); } catch { /* Access tracking is optional. */ }
      this.remember(key, bytes, expires);
      return bytes;
    } catch { return null; }
  }

  put(key: string, bytes: Buffer, generation: number): void {
    if (!keyPattern.test(key) || generation !== this.generation || bytes.length > ramLimit) return;
    this.remember(key, bytes, Date.now() + ttl);
    try {
      atomicWriteVerified(path.join(this.directory, key), bytes, (read) => {
        if (!read.equals(bytes)) throw new Error('CACHE_WRITE');
      });
      let remaining = diskLimit;
      for (const entry of this.entries().sort((a, b) => b.stat.atimeMs - a.stat.atimeMs)) {
        if (entry.stat.mtimeMs + ttl <= Date.now() || entry.stat.size > remaining) fs.unlinkSync(entry.file);
        else remaining -= entry.stat.size;
      }
    } catch { /* The memory copy remains available when disk caching fails. */ }
  }

  private entries() {
    if (!fs.existsSync(this.directory)) return [];
    return fs.readdirSync(this.directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && keyPattern.test(entry.name))
      .map(({ name }) => {
        const file = path.join(this.directory, name);
        return { file, stat: fs.lstatSync(file) };
      });
  }

  usage() {
    return { bytes: this.entries().reduce((sum, entry) => sum + entry.stat.size, 0), limit: diskLimit };
  }

  clear(): void {
    this.generation++;
    this.memory.clear();
    this.memoryBytes = 0;
    for (const entry of this.entries()) fs.unlinkSync(entry.file);
  }
}
