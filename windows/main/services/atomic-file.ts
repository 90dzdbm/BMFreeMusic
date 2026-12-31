import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function atomicWriteVerified(file: string, data: string | Uint8Array, verify: (bytes: Buffer) => void): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, '.tmp-' + path.basename(file) + '-' + randomUUID());
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    verify(fs.readFileSync(temp));
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch { /* no file remains after rename */ }
  }
}
