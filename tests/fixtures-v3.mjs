import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function makeTrack(index) {
  return {
    source: 'fixture', id: String(index), key: 'fixture:' + index,
    name: 'Test track ' + index, artist: 'Fixture', duration: 12000,
  };
}

export function legacyFixture(count = 1_000) {
  const tracks = Array.from({ length: Math.max(count, 4) }, (_, index) => makeTrack(index));
  const [a, b, c] = tracks;
  return {
    version: 1,
    queue: [a, b, a, c],
    queueIndex: 2,
    liked: tracks.slice(0, count),
    recent: tracks.slice(0, 100).map((track, index) => ({ ...track, playedAt: 1700000000000 + index })),
    playlists: [
      { id: 'large', name: 'Fixture', tracks: tracks.slice(0, count) },
      { id: 'duplicates', name: 'Fixture', tracks: [a, b, a, c] },
    ],
  };
}

export function testWav() {
  const rate = 16000;
  const count = rate * 12;
  const bytes = Buffer.alloc(44 + count * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    bytes.writeInt16LE(Math.round(2000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
  }
  return bytes;
}

if (process.argv[2] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2]);
  await mkdir(out, { recursive: true });
  const json = (name, value) => writeFile(resolve(out, name), JSON.stringify(value));
  const legacy = legacyFixture(10_000);
  await Promise.all([
    json('legacy-large.json', legacy),
    json('legacy-queue.json', { version: 1, queue: legacy.queue, queueIndex: 2 }),
    json('empty.json', { version: 1, queue: [], queueIndex: -1, playlists: [], liked: [], recent: [] }),
    writeFile(resolve(out, 'damaged.json'), '{"playlists": ['),
    writeFile(resolve(out, 'missing-lyrics.lrc'), ''),
    writeFile(resolve(out, 'large-cover.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="4096"><rect width="4096" height="4096" fill="#395568"/></svg>'),
    writeFile(resolve(out, 'test-tone.wav'), testWav()),
  ]);
}
