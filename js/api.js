// LexManager 4 - storage adapter selection.
// Tries the local server first; falls back to the in-browser (IndexedDB) store.

export class ConflictError extends Error {
  constructor(current, fields) {
    super('競合');
    this.name = 'ConflictError';
    this.current = current;
    this.fields = fields;
  }
}

// PCの返事を待つ時間。Tailscale版は回線の遅れを見込んで長め（PCが眠っているときもこの時間で見切る）
export function metaWaitMs(mode) {
  return mode === 'tailnet' ? 4000 : 1500;
}

export const NO_BACKUP_MESSAGE = 'PCにつながりません。写しもまだありません（Tailscale がオンか確かめてください）';

async function serverReachable(fetchImpl, ms) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  const probe = (async () => {
    try {
      const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
      const res = await fetchImpl('./api/meta', { signal, cache: 'no-store' });
      return !!(res && res.ok);
    } catch (e) {
      return false;
    }
  })();
  try {
    return await Promise.race([probe, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function getStore({ fetchImpl, loc, timeoutMs } = {}) {
  const { appMode } = await import('./mode.js');
  const mode = appMode(loc || globalThis.location);
  const f = fetchImpl || ((...a) => fetch(...a));
  const serverAvailable = await serverReachable(f, timeoutMs ?? metaWaitMs(mode));

  if (serverAvailable) {
    const mod = await import('./store-server.js');
    const store = new mod.ServerStore();
    await store.init();
    return store;
  }

  if (mode === 'tailnet') {
    // PCにつながらない: この端末に残した写しを読むだけで出す
    const { BackupStore } = await import('./backup.js');
    const store = new BackupStore();
    if (!(await store.init())) {
      const err = new Error(NO_BACKUP_MESSAGE);
      err.code = 'no-backup';
      throw err;
    }
    return store;
  }

  const mod = await import('./store-local.js');
  const store = new mod.LocalStore();
  await store.init();
  return store;
}
