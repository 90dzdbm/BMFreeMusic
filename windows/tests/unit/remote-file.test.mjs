import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { receiveRemoteFile } from '../../dist/services/remote-file.js';

test('remote file is published only after size and checksum verification', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'bmfm-receipt-'));
  const destination = path.join(folder, 'fixture.wav');
  const data = Buffer.from('fixture bytes');
  const expected = { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  const progress = [];
  const receive = (source, receipt = expected, signal = new AbortController().signal) =>
    receiveRemoteFile(source, destination, receipt, signal, bytes => progress.push(bytes));
  try {
    await assert.rejects(receive(Readable.from([data.subarray(1)])), /FILE_SIZE_MISMATCH/);
    await assert.rejects(receive(Readable.from([data]), { ...expected, sha256: '0'.repeat(64) }), /FILE_CHECKSUM_MISMATCH/);
    await assert.rejects(receive(Readable.from([Buffer.concat([data, data])])), /FILE_SIZE_MISMATCH/);
    const controller = new AbortController();
    await assert.rejects(receive(Readable.from((async function* () {
      yield data.subarray(0, 3);
      controller.abort();
      yield data.subarray(3);
    })()), expected, controller.signal), { name: 'AbortError' });
    assert.deepEqual(await readdir(folder), []);
    assert.deepEqual(await receive(Readable.from([data])), expected);
    assert.equal(progress.at(-1), data.length);
    await assert.rejects(receive(Readable.from([data])), { code: 'EEXIST' });
    assert.deepEqual(await readFile(destination), data);
    assert.deepEqual(await readdir(folder), ['fixture.wav']);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('remote inbox only accepts bytes from the offering device after destination approval', async () => {
  const { RemoteFileInbox } = await import('../../dist/services/remote-file.js');
  const folder = await mkdtemp(path.join(tmpdir(), 'bmfm-inbox-'));
  const inbox = new RemoteFileInbox();
  const data = Buffer.from('test audio bytes');
  const receipt = { id: 'receipt', name: 'test.wav', bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex') };
  try {
    assert.equal(inbox.offer('phone', 'Phone', { ...receipt, name: '../test.wav' }), null);
    assert.equal(inbox.offer('phone', 'Phone', receipt).phase, 'pending');
    assert.equal(await inbox.upload('phone', receipt.id, Readable.from([data]), data.length), null);
    assert.equal(inbox.accept(receipt.id, path.join(folder, receipt.name)), true);
    assert.equal(await inbox.upload('other', receipt.id, Readable.from([data]), data.length), null);
    assert.equal((await inbox.upload('phone', receipt.id, Readable.from([data]), data.length)).phase, 'saved');
    assert.deepEqual(await readFile(path.join(folder, receipt.name)), data);
    assert.equal(await inbox.upload('phone', receipt.id, Readable.from([data]), data.length), null);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
