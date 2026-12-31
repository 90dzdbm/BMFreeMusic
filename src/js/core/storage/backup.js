const SCHEMA = 1;
const unsafeKey = /^(accounts?|cookies?|auth(orization)?|password|credentials|secret|(?:access|refresh)?token|pairing|preresolved|bloburl|downloadtasks|_sync)$/i;

export function backupContent(value) {
  if (Array.isArray(value)) return value.map(backupContent);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !unsafeKey.test(key))
      .map(([key, nested]) => [key, backupContent(nested)]));
  }
  return value;
}

export function readBackupDocument(data) {
  if (!data || typeof data !== 'object' || !Object.prototype.hasOwnProperty.call(data, 'backupSchemaVersion')) return data;
  if (data.backupSchemaVersion !== SCHEMA || !data.state || typeof data.state !== 'object' || Array.isArray(data.state)) {
    const error = new Error('这份备份需要支持相应格式的应用版本。');
    error.code = 'UNKNOWN_BACKUP_SCHEMA';
    throw error;
  }
  return data.state;
}

export function makeBackupDocument(state) {
  return { backupSchemaVersion: SCHEMA, createdAt: Date.now(), state: backupContent(state) };
}

export function compareBackupList(previous, current) {
  const identify = ({ key, id, source, variant }) => JSON.stringify([key || id, source, variant]);
  const keys = (items) => (Array.isArray(items) ? items : []).filter((item) => item && typeof item === 'object').map(identify);
  const older = keys(previous);
  const newer = keys(current);
  const remaining = new Map();
  for (const key of older) remaining.set(key, (remaining.get(key) || 0) + 1);
  let added = 0;
  for (const key of newer) {
    const count = remaining.get(key) || 0;
    if (!count) added++;
    else remaining.set(key, count - 1);
  }
  const missing = older.length - (newer.length - added);
  const reordered = !added && !missing && older.some((key, i) => key !== newer[i]);
  return { added, missing, reordered };
}
