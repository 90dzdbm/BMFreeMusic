import assert from 'node:assert/strict';
import test from 'node:test';
import { RemotePairing } from '../../dist/services/remote-pairing.js';

test('remote pairing consumes invitations, requires desktop confirmation and revokes access', () => {
  const pairing = new RemotePairing(() => 1_000);
  const invitation = pairing.invite();
  assert.equal(pairing.claim('invalid', 'Phone'), null);
  const request = pairing.claim(invitation.code, ' Phone ');
  assert.equal(pairing.claim(invitation.code, 'Other phone'), null);
  assert.equal(pairing.pendingRequest().name, 'Phone');
  assert.equal(pairing.finish(request.id, request.claim), null);
  assert.equal(pairing.confirm(request.id, true), true);
  assert.equal(pairing.finish(request.id, 'invalid'), null);
  const device = pairing.finish(request.id, request.claim);
  assert.equal(pairing.finish(request.id, request.claim), null);
  assert.deepEqual(pairing.authorize(device.token), {
    id: device.id, name: 'Phone', expiresAt: device.expiresAt,
  });
  assert.deepEqual(pairing.list(), [pairing.authorize(device.token)]);
  assert.equal(pairing.revoke(device.id), true);
  assert.equal(pairing.authorize(device.token), null);
});

test('remote pairing expires requests and devices and closing ends authorization', () => {
  let now = 0;
  const pairing = new RemotePairing(() => now);
  let invitation = pairing.invite();
  now = invitation.expiresAt;
  assert.equal(pairing.claim(invitation.code, 'Phone'), null);
  invitation = pairing.invite();
  const expired = pairing.claim(invitation.code, 'Phone');
  now = expired.expiresAt;
  assert.equal(pairing.confirm(expired.id, true), false);
  const add = () => {
    const request = pairing.claim(pairing.invite().code, 'Phone');
    assert.equal(pairing.confirm(request.id, true), true);
    return pairing.finish(request.id, request.claim);
  };
  const device = add();
  now = device.expiresAt;
  assert.equal(pairing.authorize(device.token), null);
  const active = add();
  pairing.close();
  assert.equal(pairing.authorize(active.token), null);
  assert.deepEqual(pairing.list(), []);
});

test('saved pairings restore without storing bearer tokens and revoked records stay removed', () => {
  let saved = [];
  const pairing = new RemotePairing(() => 100);
  pairing.restore(saved, (records) => { saved = records; });
  const pending = pairing.claim(pairing.invite().code, 'Phone');
  pairing.confirm(pending.id, true);
  const device = pairing.finish(pending.id, pending.claim);
  assert.equal(saved.length, 1);
  assert.doesNotMatch(JSON.stringify(saved), new RegExp(device.token));
  pairing.close();
  assert.equal(pairing.authorize(device.token), null);
  pairing.restore(saved, (records) => { saved = records; });
  assert.equal(pairing.authorize(device.token).name, 'Phone');
  pairing.revoke(device.id);
  pairing.close();
  pairing.restore(saved, (records) => { saved = records; });
  assert.equal(pairing.authorize(device.token), null);
});
