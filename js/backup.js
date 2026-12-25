// Tailscale版の「読むだけの写し」。DESIGN.md §14・設計書 2026-12-26-cms-tailscale
// PCにつながったとき読み込んだデータを、この端末の IndexedDB（cms-backup）に丸ごと1件で置く。
// PCにつながらないときは BackupStore がこの写しを読むだけで出す（書き込みはすべて断る）。
// 暗号化はしない（iPhone のロックで守る。設計者の判断）。

const DB_NAME = 'cms-backup';
const STORE = 'backup';
const KEY = 'latest';
export const READ_ONLY_MESSAGE = 'オフラインのため読むだけです';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('写しの保管場所を開けません'));
  });
}

// 失敗したら false（前の写しはそのまま残る。put は1件の丸ごと置き換えなので途中の状態は残らない）
export async function saveBackup(data) {
  let db;
  try {
    db = await openDb();
    const value = {
      savedAt: new Date().toISOString(),
      data: { clients: data.clients || [], cases: data.cases || [], todos: data.todos || [] }
    };
    return await new Promise((resolve) => {
      const t = db.transaction(STORE, 'readwrite');
      t.oncomplete = () => resolve(true);
      t.onabort = () => resolve(false);
      t.onerror = () => resolve(false);
      t.objectStore(STORE).put(value, KEY);
    });
  } catch (e) {
    return false;
  } finally {
    try { db && db.close(); } catch (e) { /* 何もしない */ }
  }
}

export async function loadBackup() {
  let db;
  try {
    db = await openDb();
    return await new Promise((resolve) => {
      const t = db.transaction(STORE, 'readonly');
      const r = t.objectStore(STORE).get(KEY);
      r.onsuccess = () => resolve(r.result && r.result.data ? r.result : null);
      r.onerror = () => resolve(null);
    });
  } catch (e) {
    return null;
  } finally {
    try { db && db.close(); } catch (e) { /* 何もしない */ }
  }
}

const pad = (n) => String(n).padStart(2, '0');
export function backupLabel(savedAt) {
  const d = new Date(savedAt);
  if (isNaN(d.getTime())) return '写し（読むだけ）';
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())} 時点の写し（読むだけ）`;
}

const refuse = async () => { throw new Error(READ_ONLY_MESSAGE); };

export class BackupStore {
  constructor() {
    this.capabilities = { readOnly: true, local: false };
    this.savedAt = null;
    this._data = { clients: [], cases: [], todos: [] };
  }

  // 写しが無ければ null を返す（呼び出し側で「写しもまだありません」を出す）
  async init() {
    const b = await loadBackup();
    if (!b) return null;
    this.savedAt = b.savedAt;
    this._data = b.data;
    return { mode: 'backup', savedAt: b.savedAt };
  }

  async meta() { return { mode: 'backup', savedAt: this.savedAt }; }
  async all() { return structuredClone(this._data); }
  onChange() { return () => {}; }
  fileUrl() { return '#'; }

  // 読み出し系で写しに無いものは空の結果
  async getSettings() { return {}; }
  async getTrash() { return { items: [] }; }
  async getConflicts() { return { items: [] }; }
  async getMobileStatus() { return {}; }
  async backupStatus() { return {}; }
  async gcalStatus() { return { enabled: false, connected: false }; }
  async lockStatus() { return { enabled: false, unlocked: true }; }

  // 書き込み系はすべて断る
  create() { return refuse(); }
  update() { return refuse(); }
  remove() { return refuse(); }
  uploadFile() { return refuse(); }
  postSettings() { return refuse(); }
  restoreTrash() { return refuse(); }
  resolveConflict() { return refuse(); }
  importMobile() { return refuse(); }
  regenerateSnapshot() { return refuse(); }
  aiExtract() { return refuse(); }
  zipLookup() { return refuse(); }
  gcalConfig() { return refuse(); }
  gcalAuthStart() { return refuse(); }
  gcalCalendars() { return refuse(); }
  gcalSetCalendar() { return refuse(); }
  gcalSync() { return refuse(); }
  gcalDisconnect() { return refuse(); }
  gcalSetTbdCalendar() { return refuse(); }
  gcalFree() { return refuse(); }
  gcalTbd() { return refuse(); }
  migrationRun() { return refuse(); }
  updateApply() { return refuse(); }
}
