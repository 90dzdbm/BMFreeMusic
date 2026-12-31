"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.atomicWriteVerified = atomicWriteVerified;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_crypto_1 = require("node:crypto");
function atomicWriteVerified(file, data, verify) {
    const dir = node_path_1.default.dirname(file);
    node_fs_1.default.mkdirSync(dir, { recursive: true });
    const temp = node_path_1.default.join(dir, '.tmp-' + node_path_1.default.basename(file) + '-' + (0, node_crypto_1.randomUUID)());
    try {
        const fd = node_fs_1.default.openSync(temp, 'wx', 0o600);
        try {
            node_fs_1.default.writeFileSync(fd, data);
            node_fs_1.default.fsyncSync(fd);
        }
        finally {
            node_fs_1.default.closeSync(fd);
        }
        verify(node_fs_1.default.readFileSync(temp));
        node_fs_1.default.renameSync(temp, file);
    }
    finally {
        try {
            node_fs_1.default.unlinkSync(temp);
        }
        catch { /* no file remains after rename */ }
    }
}
