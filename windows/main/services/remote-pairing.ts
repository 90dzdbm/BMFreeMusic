import { createHash, randomBytes, randomUUID } from 'node:crypto';

const INVITE_TTL = 2 * 60 * 1000;
const DEVICE_TTL = 30 * 24 * 60 * 60 * 1000;
const DEVICE_LIMIT = 10;

export interface PairingRequest {
  id: string;
  name: string;
  expiresAt: number;
}

interface PendingPair extends PairingRequest {
  claim: string;
  approved: boolean;
}

interface PairedDevice extends PairingRequest {
  token: string;
}

const secret = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export interface StoredRemoteDevice extends PairingRequest {
  digest: string;
}

export class RemotePairing {
  private invitation: { code: string; expiresAt: number } | null = null;
  private pending: PendingPair | null = null;
  private readonly devices = new Map<string, PairingRequest>();
  private persist: ((records: StoredRemoteDevice[]) => void) | null = null;

  constructor(private readonly now = Date.now) {}

  invite() {
    this.pending = null;
    const invitation = { code: secret(), expiresAt: this.now() + INVITE_TTL };
    this.invitation = invitation;
    return { ...invitation };
  }

  claim(code: string, deviceName: string) {
    const name = typeof deviceName === 'string' ? deviceName.trim().slice(0, 80) : '';
    const invitation = this.invitation;
    if (!name || !invitation || invitation.expiresAt <= this.now() || code !== invitation.code) return null;
    this.invitation = null;
    const pending = { id: randomUUID(), name, expiresAt: invitation.expiresAt, claim: secret(), approved: false };
    this.pending = pending;
    return { id: pending.id, claim: pending.claim, expiresAt: pending.expiresAt };
  }

  pendingRequest(): PairingRequest | null {
    const pending = this.activeRequest();
    return pending && { id: pending.id, name: pending.name, expiresAt: pending.expiresAt };
  }

  confirm(id: string, accepted: boolean): boolean {
    const pending = this.activeRequest();
    if (!pending || id !== pending.id) return false;
    if (accepted) pending.approved = true;
    else this.pending = null;
    return true;
  }

  finish(id: string, claim: string): PairedDevice | null {
    const pending = this.activeRequest();
    if (!pending?.approved || id !== pending.id || claim !== pending.claim) return null;
    if (this.list().length >= DEVICE_LIMIT) return null;
    const descriptor = { id, name: pending.name, expiresAt: this.now() + DEVICE_TTL };
    const token = secret();
    const hash = digest(token);
    this.persist?.([...this.records(), { ...descriptor, digest: hash }]);
    this.devices.set(hash, descriptor);
    this.pending = null;
    return { ...descriptor, token };
  }

  authorize(token: string): PairingRequest | null {
    const hash = digest(token);
    const device = this.devices.get(hash);
    if (!device) return null;
    if (device.expiresAt <= this.now()) {
      this.devices.delete(hash);
      return null;
    }
    return { ...device };
  }

  list(): PairingRequest[] {
    return this.records().map(({ id, name, expiresAt }) => ({ id, name, expiresAt }));
  }

  restore(records: StoredRemoteDevice[], persist: (records: StoredRemoteDevice[]) => void): void {
    this.close();
    this.persist = persist;
    for (const record of records) {
      if (this.devices.size >= DEVICE_LIMIT) break;
      if (!record || !/^[a-f0-9]{64}$/.test(record.digest)
          || typeof record.id !== 'string' || typeof record.name !== 'string'
          || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= this.now()) continue;
      this.devices.set(record.digest, { id: record.id, name: record.name, expiresAt: record.expiresAt });
    }
  }

  revoke(id: string): boolean {
    const found = this.records().find((device) => device.id === id);
    if (!found) return false;
    this.persist?.(this.records().filter((device) => device.id !== id));
    return this.devices.delete(found.digest);
  }

  private records(): StoredRemoteDevice[] {
    const result: StoredRemoteDevice[] = [];
    for (const [digest, device] of this.devices) {
      if (device.expiresAt <= this.now()) this.devices.delete(digest);
      else result.push({ ...device, digest });
    }
    return result;
  }

  close(): void {
    this.invitation = null;
    this.pending = null;
    this.devices.clear();
    this.persist = null;
  }

  private activeRequest(): PendingPair | null {
    if (this.pending && this.pending.expiresAt <= this.now()) this.pending = null;
    return this.pending;
  }
}
