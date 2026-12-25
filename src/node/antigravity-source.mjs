// Antigravity (`agy`) as a source of usage records next to the transcript roots and OpenCode.
// Each conversation is its own SQLite database, in the agy CLI's folder or in one of Orca's agy sessions,
// so each `.db` (plus its `-wal`) is stat-checked first, queried incrementally past its last seen
// `gen_metadata.idx`, and persisted across restarts in its own cache file.
import fsp from 'node:fs/promises';
import os from 'node:os';
import { decodeTable, encodeTable } from '../core/table-codec.mjs';
import { NameDict } from '../core/table.mjs';
import { antigravityKey, findAntigravityFolders, readAntigravityDb } from './antigravity-db.mjs';
import { isTurnedOff, pathFor } from './paths.mjs';

const CACHE_VERSION = 1;

export function createAntigravitySource({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  fs = fsp,
  names = new NameDict(),
  cacheFile = null,
} = {}) {
  const p = pathFor(platform);
  let dbs = new Map(); // database path -> { key, table, rows, cursor, size, latest }
  let loaded = false;
  let dirty = false;

  return { scan, flush, reset };

  // `{ sources, folders, files, errors, changed }`. `force` (Refresh) also drops deleted rows.
  // `disabled` is the turned-off list from settings; a turned-off folder keeps its tables in memory, so
  // turning it on again queries nothing that did not change.
  async function scan({ force = false, disabled = [] } = {}) {
    const out = { sources: [], folders: [], files: 0, errors: 0, changed: false };
    const found = await findAntigravityFolders({ fs, platform, env, home });
    // Loaded once a conversations folder exists, so a machine without Antigravity never opens the cache file.
    if (!loaded && found.some((f) => !f.missing)) {
      loaded = true;
      await loadCache();
    }
    const seen = new Set();
    const kept = []; // folders whose databases were not listed, so what is known about them stays
    for (const f of found) {
      const off = isTurnedOff(f.dir, disabled, platform);
      if (f.missing || off) {
        kept.push(f.dir);
        out.folders.push(folder({ path: f.dir, source: f.source, state: f.missing ? 'empty' : 'off' }));
      } else {
        out.folders.push(await scanFolder(f, { force, out, seen, kept }));
      }
    }
    for (const path of [...dbs.keys()]) {
      if (seen.has(path) || kept.some((dir) => path.startsWith(dir + p.sep))) continue;
      dbs.delete(path);
      out.changed = dirty = true;
    }
    return out;
  }

  // Reads what changed in one listed folder, adds its tables to `out`, and returns its status.
  async function scanFolder(found, { force, out, seen, kept }) {
    let files = 0;
    let records = 0;
    let latest = -Infinity;
    let state = 'ok';
    let message = null;
    const warn = (text) => {
      state = 'warning';
      message ??= text;
    };
    const use = (path, entry) => {
      if (entry.table.length > 0) out.sources.push({ id: path, table: entry.table });
      out.files++;
      files++;
      records += entry.table.length;
      if (entry.latest > latest) latest = entry.latest;
    };
    // Keep what was already read, as a transcript folder that fails to list does.
    const failed = found.error ? [{ dir: found.dir, error: found.error }] : found.failed;
    for (const { dir, error } of failed) {
      out.errors++;
      warn(`Cannot list Antigravity data (${error?.code ?? 'error'})`);
      kept.push(dir);
      for (const [path, entry] of dbs) if (path.startsWith(dir + p.sep)) use(path, entry);
    }
    for (const db of found.dbs) {
      seen.add(db.path);
      let key;
      try {
        key = await antigravityKey({ fs, path: db.path });
      } catch {
        out.errors++;
        warn('Some Antigravity data could not be read');
        continue;
      }
      if (key === null) {
        if (dbs.delete(db.path)) out.changed = dirty = true;
        continue;
      }
      let entry = dbs.get(db.path);
      if (!entry || entry.key !== key || force) {
        const before = entry?.table;
        const version = before?.version;
        const result = await readAntigravityDb({ fs, path: db.path, key, names, prior: entry ?? null, checkDeleted: force });
        if (result.status === 'ok') {
          if (result.table !== before || result.table.version !== version) {
            out.changed = true;
            entry = { key, table: result.table, rows: result.rows, cursor: result.cursor, size: result.size, gens: result.gens, latest: maxMs(result.table) };
          } else {
            entry = { ...entry, key, cursor: result.cursor, size: result.size, gens: result.gens };
          }
          dbs.set(db.path, entry);
          dirty = true;
        } else if (result.status === 'missing') {
          if (dbs.delete(db.path)) out.changed = dirty = true;
          continue;
        } else if (result.status === 'unsupported') {
          warn(result.error);
        } else {
          out.errors++;
          warn('Some Antigravity data could not be read');
        }
      }
      if (entry) use(db.path, entry);
    }
    if (state === 'ok' && found.dbs.length === 0) state = 'empty';
    return folder({
      path: found.dir,
      source: found.source,
      state,
      files,
      records,
      latestRecordAt: latest > -Infinity ? new Date(latest).toISOString() : null,
      message,
    });
  }

  function reset() {
    if (dbs.size > 0) dirty = true;
    dbs = new Map();
    loaded = true;
  }

  async function flush() {
    if (!cacheFile || !dirty) return;
    dirty = false;
    const out = {};
    for (const [path, e] of dbs) out[path] = { key: e.key, cursor: e.cursor, size: e.size, gens: e.gens, table: encodeTable(e.table) };
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    try {
      await fs.mkdir(p.dirname(cacheFile), { recursive: true });
      await fs.writeFile(tmp, JSON.stringify({ version: CACHE_VERSION, dbs: out }));
      await fs.rename(tmp, cacheFile);
    } catch (error) {
      dirty = true;
      await fs.unlink(tmp).catch(() => {});
      throw error;
    }
  }

  async function loadCache() {
    if (!cacheFile) return;
    let raw;
    try {
      raw = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
    } catch {
      return;
    }
    if (raw?.version !== CACHE_VERSION || !isObject(raw.dbs)) return;
    for (const [path, e] of Object.entries(raw.dbs)) {
      if (!isObject(e) || typeof e.key !== 'string' || !Number.isFinite(e.cursor) || !Number.isFinite(e.size) || !Number.isFinite(e.gens)) continue;
      let table;
      try {
        table = decodeTable(e.table, names);
      } catch {
        continue;
      }
      const rows = new Map();
      for (let i = 0; i < table.length; i++) if (table.keys[i] !== undefined) rows.set(table.keys[i], i);
      dbs.set(path, { key: e.key, table, rows, cursor: e.cursor, size: e.size, gens: e.gens, latest: maxMs(table) });
    }
  }
}

function folder({ path, source = 'default', state, files = 0, records = 0, latestRecordAt = null, message = null }) {
  return { path, kind: 'antigravity', source, state, files, records, latestRecordAt, ...(message ? { message } : {}) };
}

function maxMs(table) {
  let max = -Infinity;
  for (let i = 0; i < table.length; i++) if (table.ms[i] > max) max = table.ms[i];
  return max;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
