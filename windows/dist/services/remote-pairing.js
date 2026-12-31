"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RemotePairing = void 0;
const node_crypto_1 = require("node:crypto");
const INVITE_TTL = 2 * 60 * 1000;
const DEVICE_TTL = 30 * 24 * 60 * 60 * 1000;
const DEVICE_LIMIT = 10;
const secret = () => (0, node_crypto_1.randomBytes)(32).toString('base64url');
const digest = (token) => (0, node_crypto_1.createHash)('sha256').update(token).digest('hex');
class RemotePairing {
    now;
    invitation = null;
    pending = null;
    devices = new Map();
    persist = null;
    constructor(now = Date.now) {
        this.now = now;
    }
    invite() {
        this.pending = null;
        const invitation = { code: secret(), expiresAt: this.now() + INVITE_TTL };
        this.invitation = invitation;
        return { ...invitation };
    }
    claim(code, deviceName) {
        const name = typeof deviceName === 'string' ? deviceName.trim().slice(0, 80) : '';
        const invitation = this.invitation;
        if (!name || !invitation || invitation.expiresAt <= this.now() || code !== invitation.code)
            return null;
        this.invitation = null;
        const pending = { id: (0, node_crypto_1.randomUUID)(), name, expiresAt: invitation.expiresAt, claim: secret(), approved: false };
        this.pending = pending;
        return { id: pending.id, claim: pending.claim, expiresAt: pending.expiresAt };
    }
    pendingRequest() {
        const pending = this.activeRequest();
        return pending && { id: pending.id, name: pending.name, expiresAt: pending.expiresAt };
    }
    confirm(id, accepted) {
        const pending = this.activeRequest();
        if (!pending || id !== pending.id)
            return false;
        if (accepted)
            pending.approved = true;
        else
            this.pending = null;
        return true;
    }
    finish(id, claim) {
        const pending = this.activeRequest();
        if (!pending?.approved || id !== pending.id || claim !== pending.claim)
            return null;
        if (this.list().length >= DEVICE_LIMIT)
            return null;
        const descriptor = { id, name: pending.name, expiresAt: this.now() + DEVICE_TTL };
        const token = secret();
        const hash = digest(token);
        this.persist?.([...this.records(), { ...descriptor, digest: hash }]);
        this.devices.set(hash, descriptor);
        this.pending = null;
        return { ...descriptor, token };
    }
    authorize(token) {
        const hash = digest(token);
        const device = this.devices.get(hash);
        if (!device)
            return null;
        if (device.expiresAt <= this.now()) {
            this.devices.delete(hash);
            return null;
        }
        return { ...device };
    }
    list() {
        return this.records().map(({ id, name, expiresAt }) => ({ id, name, expiresAt }));
    }
    restore(records, persist) {
        this.close();
        this.persist = persist;
        for (const record of records) {
            if (this.devices.size >= DEVICE_LIMIT)
                break;
            if (!record || !/^[a-f0-9]{64}$/.test(record.digest)
                || typeof record.id !== 'string' || typeof record.name !== 'string'
                || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= this.now())
                continue;
            this.devices.set(record.digest, { id: record.id, name: record.name, expiresAt: record.expiresAt });
        }
    }
    revoke(id) {
        const found = this.records().find((device) => device.id === id);
        if (!found)
            return false;
        this.persist?.(this.records().filter((device) => device.id !== id));
        return this.devices.delete(found.digest);
    }
    records() {
        const result = [];
        for (const [digest, device] of this.devices) {
            if (device.expiresAt <= this.now())
                this.devices.delete(digest);
            else
                result.push({ ...device, digest });
        }
        return result;
    }
    close() {
        this.invitation = null;
        this.pending = null;
        this.devices.clear();
        this.persist = null;
    }
    activeRequest() {
        if (this.pending && this.pending.expiresAt <= this.now())
            this.pending = null;
        return this.pending;
    }
}
exports.RemotePairing = RemotePairing;
