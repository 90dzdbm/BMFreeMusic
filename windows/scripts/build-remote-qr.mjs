import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));

export function buildRemoteQr(outfile) {
  return build({
    stdin: {
      contents: "export { toDataURL, create } from 'qrcode'; export { default as decode } from 'jsqr';",
      resolveDir: here,
      sourcefile: 'remote-qr-entry.js',
    },
    platform: 'browser',
    bundle: true,
    minify: true,
    target: 'chrome49',
    format: 'iife',
    globalName: 'bmfmRemoteQr',
    legalComments: 'eof',
    outfile,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Expected output path');
  await buildRemoteQr(path.resolve(process.argv[2]));
}
