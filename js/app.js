// LexManager 4 - application bootstrap: storage init, hash router, shared ctx.

import { getStore, metaWaitMs } from './api.js';
import { appMode, isPhone } from './mode.js';
import { backupLabel } from './backup.js';
import { showToast } from './ui/toast.js';
import { openDialog, confirmDialog } from './ui/dialog.js';
import { showLockScreen, isLockShown, IdleWatcher, asciiPasswordInput } from './lock.js';
import { APP_VERSION } from './version.js';

const viewRoot = document.getElementById('view-root');

const ROUTES = [
  { pattern: /^#\/home\/?$/, view: 'home', params: () => ({}) },
  { pattern: /^#\/clients\/?$/, view: 'clients', params: () => ({}) },
  { pattern: /^#\/clients\/([^/]+)\/?$/, view: 'client-detail', params: (m) => ({ id: decodeURIComponent(m[1]) }) },
  { pattern: /^#\/cases\/?$/, view: 'cases', params: () => ({}) },
  { pattern: /^#\/cases\/([^/]+)\/?$/, view: 'case-detail', params: (m) => ({ id: decodeURIComponent(m[1]) }) },
  { pattern: /^#\/todos\/?$/, view: 'todos', params: () => ({}) },
  { pattern: /^#\/tools\/?$/, view: 'tools', params: () => ({}) },
  { pattern: /^#\/tools\/([^/]+)\/?$/, view: 'tools', params: (m) => ({ tool: decodeURIComponent(m[1]) }) },
  { pattern: /^#\/settings\/?$/, view: 'settings', params: () => ({}) },
  { pattern: /^#\/settings\/([^/]+)\/?$/, view: 'settings', params: (m) => ({ section: decodeURIComponent(m[1]) }) },
  { pattern: /^#\/search(?:\?(.*))?$/, view: 'search', params: (m) => Object.fromEntries(new URLSearchParams(m[1] || '')) }
];

const state = {
  store: null,
  data: { clients: [], cases: [], todos: [] },
  currentView: null,
  currentUnsavedCheck: null
};


function matchRoute(hash) {
  for (const route of ROUTES) {
    const m = hash.match(route.pattern);
    if (m) return { view: route.view, params: route.params(m) };
  }
  return null;
}

function setActiveNav(hash) {
  const base = '#/' + (hash.replace(/^#\//, '').split(/[/?]/)[0] || 'home');
  document.querySelectorAll('.nav-link, .tab-link').forEach((a) => {
    a.classList.toggle('active', a.getAttribute('data-hash') === base);
  });
}

async function refreshData() {
  state.data = await state.store.all();
  return state.data;
}

// 画面内（ダイアログ以外）の編集フォームに入力があれば「未保存あり」とみなす
function hasDirtyForm() {
  return [...viewRoot.querySelectorAll('form')].some((f) => f.dataset.dirty === '1' && f.isConnected);
}
viewRoot.addEventListener('input', (e) => {
  const f = e.target.closest && e.target.closest('form');
  if (f) f.dataset.dirty = '1';
});
viewRoot.addEventListener('change', (e) => {
  const f = e.target.closest && e.target.closest('form');
  if (f) f.dataset.dirty = '1';
});
let leavingConfirmed = false; // ホームボタンで LEX Home へ移ることを確認済み
window.addEventListener('pageshow', () => { leavingConfirmed = false; }); // 戻るボタンで戻ってきたときは元に戻す
window.addEventListener('beforeunload', (e) => {
  if (!leavingConfirmed && hasDirtyForm()) { e.preventDefault(); e.returnValue = ''; }
});

function buildCtx() {
  return {
    store: state.store,
    caps: state.store.capabilities,
    toast: (msg, type) => showToast(msg, type),
    // 確認ダイアログ。opts = {okLabel:'削除する', danger:true} 等（ボタンの文言で何が起きるか分かるようにする）
    confirm: (msg, opts) => confirmDialog(msg, opts),
    navigate: (hash) => {
      if (location.hash === hash) {
        render();
      } else {
        location.hash = hash;
      }
    },
    openDialog: (opts) => openDialog(opts),
    // 上の帯の中央の画面名を差し替える（ツール・設定の各欄など）
    setTitle: (text) => { const t = document.getElementById('hdrTitle'); if (t) t.textContent = text; },
    getData: () => state.data,
    // iPhone版のOneDrive自動同期（未接続・PC版では null）
    get autosync() { return state.autosync || null; },
    // 画面ロック: 設定を変えたら呼ぶ（自動ロックの時間を反映）／今すぐロック
    lockConfigChanged: () => setupLock(),
    lockNow: () => lockNow(),
    refresh: async () => {
      await refreshData();
      return state.data;
    },
    // 現在の画面（一覧｜詳細の両ペイン）を描き直す。保存後に一覧側の表示も更新するため。
    rerender: () => render({ force: true }),
    unsavedGuard: {
      set(checkFn) {
        state.currentUnsavedCheck = checkFn;
      },
      clear() {
        state.currentUnsavedCheck = null;
      },
      async check() {
        const custom = typeof state.currentUnsavedCheck === 'function' && state.currentUnsavedCheck();
        if (!custom && !hasDirtyForm()) return true;
        return confirmDialog('保存されていない変更があります。移動しますか？（入力した内容は失われます）', { okLabel: '移動する' });
      }
    }
  };
}

// 一覧｜詳細の2ペイン表示（幅が狭いときはCSSでどちらか一方だけ表示）
const PANES = {
  'clients': { list: 'clients', detail: null, label: '顧客', hash: '#/clients' },
  'client-detail': { list: 'clients', detail: 'client-detail', label: '顧客', hash: '#/clients' },
  'cases': { list: 'cases', detail: null, label: '案件', hash: '#/cases' },
  'case-detail': { list: 'cases', detail: 'case-detail', label: '案件', hash: '#/cases' }
};


async function renderTwoPane(pane, match, ctx) {
  const wrap = document.createElement('div');
  wrap.className = 'two-pane' + (pane.detail ? ' has-detail' : '');
  const left = document.createElement('div');
  left.className = 'pane-list';
  const right = document.createElement('div');
  right.className = 'pane-detail';
  wrap.append(left, right);
  viewRoot.appendChild(wrap);

  const listMod = await import(`./views/${pane.list}.js`);
  const jobs = [listMod.render(left, { activeId: match.params.id }, ctx)];
  if (pane.detail) {
    const body = document.createElement('div');
    right.appendChild(body);
    const detailMod = await import(`./views/${pane.detail}.js`);
    jobs.push(detailMod.render(body, match.params, ctx));
  } else {
    const ph = document.createElement('div');
    ph.className = 'pane-placeholder';
    ph.textContent = `左の一覧から${pane.label}を選んでください`;
    right.appendChild(ph);
  }
  await Promise.all(jobs);
}

// ---------------- 上の帯（業務アプリ統合 設計書 §5.2）とホームボタン（§6.2） ----------------
// 左＝ホームボタン（一番上の画面。押すと LEX Home へ移る）／‹ 戻る（下の階層）、中央＝画面名、右＝検索（PCのみ）と⚙（必ず一番右）。
// 2026-12-26 ⊞アプリ切替（一覧）を廃止し、ホームボタンに統一した（Dashboard・Mail・Remote App と同じ形）。

// 行き先の控え表は 設計書 §10（DX\docs\2026-12-18-gyomu-apps-integration-design.md）。
// ポートやURLを変えたら、秘書ダッシュボード・webedit の行き先も同じに直す。
// pc＝事務所PCで開いたとき、phone＝iPhone版（GitHub Pages）で開いたとき。
export const HOME_LINK = { pc: 'http://127.0.0.1:8766/apps/', phone: 'https://office-dpc03.tail2a9308.ts.net/apps/' };
// PCでホームボタンの行き先を LEX Home のアプリの窓で開くか（この端末の設定。settings.js と同じ名前）
export const APP_WINDOW_KEY = 'lm-app-window';

// 画面名（帯の中央）
const VIEW_TITLES = {
  home: 'ホーム', clients: '顧客', 'client-detail': '顧客', cases: '案件', 'case-detail': '案件',
  todos: 'ToDo', tools: 'ツール', settings: '設定', search: '検索'
};
// 一番上の画面（左にホームボタンを出す）。それ以外は「‹ 戻る」
const TOP_VIEWS = new Set(['home', 'clients', 'cases', 'todos', 'tools', 'search']);

function isTopScreen(match) {
  if (!TOP_VIEWS.has(match.view)) return false;
  return !(match.view === 'tools' && match.params.tool);
}

/** 「‹ 戻る」の行き先（直前の画面が分からないとき・同じ一覧から来たとき） */
function parentHash(match) {
  if (match.view === 'client-detail') return '#/clients';
  if (match.view === 'case-detail') return '#/cases';
  if (match.view === 'tools') return '#/tools';
  if (match.view === 'settings' && match.params.section) return '#/settings';
  return '#/home';
}

let currentMatch = null;

function updateHeader(match, hash) {
  currentMatch = match;
  const title = document.getElementById('hdrTitle');
  if (title) title.textContent = VIEW_TITLES[match.view] || 'CMS';
  const top = isTopScreen(match);
  const back = document.getElementById('hdrBack');
  const home = document.getElementById('hdrHome');
  if (back) {
    back.hidden = top;
    back.title = '前の画面へ戻る';
  }
  if (home) home.hidden = !top;
  const gear = document.getElementById('hdrSettings');
  if (gear) gear.hidden = match.view === 'settings'; // 設定の中では⚙を出さない（webedit と同じ）
}

function goBack() {
  const match = currentMatch || matchRoute(location.hash) || matchRoute('#/home');
  const parent = parentHash(match);
  const from = fromHash ? matchRoute(fromHash) : null;
  // 別の画面（ホーム・ToDo・別の種類の詳細など）から来たときはその画面へ（ホーム画面に置いたiPhoneアプリには戻るボタンがないため）。
  // 同じ一覧・同じ種類の画面から来たとき、直前が分からないときは一つ上の画面へ。
  const parentView = matchRoute(parent);
  const sameFamily = from && (from.view === match.view || (parentView && from.view === parentView.view && fromHash === parent));
  if (from && !sameFamily) history.back();
  else location.hash = parent;
}

/** ホームボタン: 端末に合わせて行き先と開き方を整え、未保存の入力を守ってから LEX Home へ移る */
function wireHomeButton() {
  const home = document.getElementById('hdrHome');
  if (!home) return;
  const phone = isPhone();
  home.href = phone ? HOME_LINK.phone : HOME_LINK.pc;
  if (phone) home.title = 'LEX Home に戻る（iPhoneはTailscaleをオンにしてから）';
  home.addEventListener('click', async (e) => {
    // PC（設計書 §6.3）: 設定でオンにしたときだけ、LEX Home のアプリの窓で開く（target=_blank）。
    // オフ（既定）とiPhone版は、同じタブで移る（§3-11）。
    const ownWindow = !phone && localStorage.getItem(APP_WINDOW_KEY) === '1';
    if (ownWindow) { home.target = '_blank'; home.rel = 'noopener'; return; }
    home.removeAttribute('target');
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return; // Ctrl+クリック等は新しいタブのまま
    e.preventDefault();
    // 未保存の入力があれば、画面の移動と同じ確認を出してから移る
    const custom = typeof state.currentUnsavedCheck === 'function' && state.currentUnsavedCheck();
    if (custom || hasDirtyForm()) {
      const ok = await confirmDialog('保存されていない変更があります。移動しますか？（入力した内容は失われます）', { okLabel: '移動する' });
      if (!ok) return;
      leavingConfirmed = true; // ブラウザの「このサイトを離れますか」を二重に出さない
    }
    location.href = home.href;
  });
}

function wireHeader() {
  const back = document.getElementById('hdrBack');
  if (back) back.addEventListener('click', goBack);
  wireHomeButton();
}

let lastHash = null;

async function render({ force = false } = {}) {
  const hash = location.hash || '#/home';
  const match = matchRoute(hash) || matchRoute('#/home');

  const ctx = buildCtx();
  if (!force && hash !== lastHash) {
    const guardOk = await ctx.unsavedGuard.check();
    if (!guardOk) {
      // 移動を取り消して元の画面に留まる
      if (lastHash) history.replaceState(null, '', lastHash);
      return;
    }
  }
  ctx.unsavedGuard.clear();
  lastHash = hash;
  setActiveNav(hash);

  const scrollY = hash === lastRenderedHash ? window.scrollY : 0;
  // 直前の画面（同じ画面の再描画ではそのまま引き継ぐ）。詳細画面の「← ○○に戻る」に使う
  if (hash !== lastRenderedHash) fromHash = lastRenderedHash;
  lastRenderedHash = hash;
  updateHeader(match, hash);
  viewRoot.innerHTML = '';
  try {
    state.currentView = match.view;
    const pane = PANES[match.view];
    if (pane) {
      await renderTwoPane(pane, match, ctx);
    } else {
      const mod = await import(`./views/${match.view}.js`);
      await mod.render(viewRoot, match.params, ctx);
    }
    if (document.body.classList.contains('read-only')) disableEditing(viewRoot);
    window.scrollTo(0, scrollY);
  } catch (err) {
    console.error('view load error', err);
    viewRoot.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'error-state';
    box.textContent = `画面の読み込みに失敗しました: ${(err && err.message) || err}`;
    // 更新直後に新旧のファイルが混ざった場合などは、保存済みの画面ファイルを捨てて読み直せば直る
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn-primary';
    retry.style.marginTop = '12px';
    retry.textContent = '最新の画面を読み込み直す';
    retry.addEventListener('click', reloadFresh);
    box.appendChild(document.createElement('br'));
    box.appendChild(retry);
    viewRoot.appendChild(box);
  }
}

/** 保存済みの画面ファイル（Service Worker のキャッシュ）を消して読み直す。データ（IndexedDB）は消さない。 */
async function reloadFresh() {
  try {
    // CMS 自身のキャッシュだけを消す（同じサイトに置く Mail・Dashboard・LEX Home の分は残す）
    if (window.caches) {
      for (const k of await caches.keys()) {
        if (k.startsWith('cms-shell-') || k.startsWith('lexmanager-shell-')) await caches.delete(k);
      }
    }
    if (navigator.serviceWorker) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update().catch(() => {});
    }
  } catch (e) {
    console.warn('cache clear failed', e);
  }
  location.reload();
}
let lastRenderedHash = null;
let fromHash = null;

function wireNav() {
  document.querySelectorAll('.nav-link, .tab-link').forEach((a) => {
    a.addEventListener('click', (e) => {
      // let default hash navigation happen; just close mobile sidebar if open
      document.body.classList.remove('sidebar-open');
    });
  });
  const toggle = document.getElementById('navToggle');
  if (toggle) {
    toggle.addEventListener('click', () => {
      document.body.classList.toggle('sidebar-open');
    });
  }
}

function wireSearch() {
  const input = document.getElementById('globalSearchInput');
  if (!input) return;
  // タッチ端末（iPhone・iPad等）にはキーボードショートカットの案内を出さない
  if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) input.placeholder = '顧客・案件・ToDoを検索';
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const q = input.value.trim();
      location.hash = `#/search?q=${encodeURIComponent(q)}`;
    }
  });
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const q = input.value.trim();
      if (!location.hash.startsWith('#/search')) {
        location.hash = `#/search${q ? `?q=${encodeURIComponent(q)}` : ''}`;
      }
      setTimeout(() => input.focus(), 0);
    }
  });
}

async function registerServiceWorkerIfNeeded() {
  if (appMode() === 'pc') return;
  if (!('serviceWorker' in navigator)) return;
  // 新しい版が有効になったら、画面を1回だけ読み直す（読み込み済みの古いファイルと新しいファイルを混ぜないため）。
  // 未保存の入力があるときは読み直さず、次に開いたときに反映する。
  if (navigator.serviceWorker.controller) {
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      const unsaved = hasDirtyForm() || (typeof state.currentUnsavedCheck === 'function' && state.currentUnsavedCheck());
      if (unsaved) { showToast('アプリが更新されました。保存後に開き直すと反映されます', 'info'); return; }
      reloaded = true;
      location.reload();
    });
  }
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    // ホーム画面のアプリは開きっぱなしになりやすいので、前面に戻ったときにも更新を確認する
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  } catch (e) {
    console.warn('service worker registration failed', e);
  }
}

// パスワードで保護されたiPhone内データのロック解除
async function unlockLoop(store) {
  viewRoot.innerHTML = '';
  const box = document.createElement('form');
  box.className = 'section quick-form';
  box.style.maxWidth = '420px';
  box.style.margin = '40px auto';
  // 見出し・ボタンは自動ロックの画面（lock.js showLockScreen）とそろえる
  box.innerHTML = '<h2>CMSはロック中です</h2><p class="text-muted">この端末のCMSのデータはパスワードで保護されています。</p>' +
    '<label>パスワード<input type="password" autocomplete="current-password" required></label>' +
    '<p class="text-error" aria-live="polite"></p><button class="btn btn-primary" type="submit">ロック解除</button>' +
    '<button class="btn-link lock-forgot" type="button">パスワードを忘れた場合</button>';
  viewRoot.appendChild(box);
  const input = box.querySelector('input');
  const msg = box.querySelector('.text-error');
  if (store.passwordIsAscii && store.passwordIsAscii()) asciiPasswordInput(input, msg);
  input.focus();
  await new Promise((resolve) => {
    // 復旧コードで開き直せたら、そのまま開く
    box.querySelector('.lock-forgot').addEventListener('click', async () => { if ((await forgotIphonePassword(store)) === true) resolve(); });
    box.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = '確認しています…';
      if (await store.unlock(input.value)) {
        resolve();
      } else {
        msg.textContent = 'パスワードが違います';
        input.select();
      }
    });
  });
  viewRoot.innerHTML = '';
}

// ---------------- 画面ロック（DESIGN.md §15） ----------------
// PC: パスワード（サーバーで確認。ロック中はサーバーがデータを出さない）。iPhone: パスワード（画面だけ隠し、同期は続ける）。
let idleWatcher = null;

/** PC版でパスワードを忘れたとき: このPCで解除用のファイルを実行してもらう（データには触れない） */
function forgotPcPassword() {
  const body = document.createElement('div');
  body.innerHTML = '<p>このPCで、LexManagerのフォルダにある<strong>「LexManager-lock-reset.bat」</strong>をダブルクリックしてください。ロックが外れます（データは消えません）。</p>' +
    '<p class="text-muted">フォルダ: C:\\Users\\（ユーザー名）\\ClaudeSessions\\DX\\lexmanager-app<br>（コマンドで行う場合: python -m lexmanager lock-reset）</p>' +
    '<p>実行後、CMSの画面を開き直すと、パスワードなしで開けます。新しいパスワードは設定画面の「画面ロック」で設定してください。</p>';
  openDialog({ title: 'パスワードを忘れた場合', bodyNode: body, actions: [{ label: '閉じる', primary: true }] });
}

/**
 * iPhone版でパスワードを忘れたとき。復旧コードがあれば、それで開き直す（データは消えない）。
 * なければ（または選べば）この端末のデータを消して初期化する。開き直せたら true。
 */
async function forgotIphonePassword(store) {
  if (store.hasRecovery && store.hasRecovery()) {
    const choice = await new Promise((resolve) => {
      const body = document.createElement('p');
      body.textContent = '控えておいた「復旧コード」があれば、データを消さずに新しいパスワードを設定できます。';
      openDialog({
        title: 'パスワードを忘れた場合',
        bodyNode: body,
        actions: [
          { label: 'この端末を初期化する', danger: true, onClick: () => resolve('reset') },
          { label: '復旧コードで開き直す', primary: true, onClick: () => resolve('recover') }
        ],
        onClose: () => resolve(null)
      });
    });
    if (choice === 'recover') return recoverWithCode(store);
    if (choice !== 'reset') return false;
  }
  return resetIphoneData(store);
}

/** 復旧コード → 新しいパスワード → 新しい復旧コードを控える → 保存。開き直せたら true */
async function recoverWithCode(store) {
  const { asciiPasswordInput, showRecoveryCodeDialog } = await import('./lock.js');
  const { normalizeRecoveryCode, PASSWORD_MIN } = await import('./store-local.js');
  let prepared = null;
  const ok = await new Promise((resolve) => {
    const form = document.createElement('form');
    form.className = 'quick-form';
    form.innerHTML = '<label>復旧コード<input type="text" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-…"></label>' +
      `<label>新しいパスワード（${PASSWORD_MIN}文字以上・半角英数字と記号）<input type="password" name="p1" autocomplete="new-password"></label>` +
      '<label>新しいパスワード（もう一度）<input type="password" name="p2" autocomplete="new-password"></label>' +
      '<p class="text-error" aria-live="polite"></p>';
    form.addEventListener('submit', (e) => e.preventDefault());
    const err = form.querySelector('.text-error');
    asciiPasswordInput(form.p1, err);
    asciiPasswordInput(form.p2, err);
    openDialog({
      title: '復旧コードで開き直す',
      bodyNode: form,
      actions: [
        { label: 'キャンセル', onClick: () => resolve(false) },
        { label: '次へ', primary: true, onClick: async () => {
          if (form.p1.value !== form.p2.value) { err.textContent = '2回の入力が一致しません'; return 'keep-open'; }
          err.textContent = '確認しています…（数秒かかります）';
          try {
            const rec = await store.beginRecovery(form.code.value);
            prepared = rec.finish(form.p1.value);
          } catch (e) {
            err.textContent = e.message;
            return 'keep-open';
          }
          resolve(true);
          return undefined;
        } }
      ],
      onClose: () => resolve(false)
    });
  });
  if (!ok || !prepared) return false;
  // 新しい復旧コードを控えてもらってから保存する（控える前にやめたら何も変わらない）
  if (!(await showRecoveryCodeDialog(prepared.code, { normalize: normalizeRecoveryCode }))) {
    showToast('何も変更していません（以前の復旧コードは引き続き使えます）', 'info');
    return false;
  }
  try {
    await prepared.commit();
  } catch (e) {
    showToast('保存に失敗しました（何も変更していません）: ' + e.message, 'error');
    return false;
  }
  showToast('新しいパスワードを設定しました', 'success');
  return true;
}

/** この端末のデータを消して初期状態に戻す（PCのデータは残る） */
async function resetIphoneData(store) {
  const ok1 = await confirmDialog('パスワードは元に戻せないため、この端末のCMSのデータを消して初期状態に戻します。\n\n・PC（事務所PC）のデータは消えません。\n・初期化のあと、設定でOneDriveに接続し直すと、PCの最新データが読み込まれます（アプリケーションIDの入力からやり直しになります）。\n・この端末からPCにまだ送っていない変更は失われます。\n\n初期化しますか？', { okLabel: '初期化へ進む', danger: true });
  if (!ok1) return;
  const ok2 = await confirmDialog('本当に、この端末のCMSのデータを消しますか？（元に戻せません）', { okLabel: '消して初期化する', danger: true });
  if (!ok2) return;
  await store.resetDevice();
  location.reload();
}

async function lockNow({ serverAlreadyLocked = false, rerender = serverAlreadyLocked } = {}) {
  if (isLockShown()) return;
  const store = state.store;
  if (store.lockStatus) {
    if (!serverAlreadyLocked) { try { await store.lockScreen(); } catch (e) { /* 既にロック中 */ } }
    await showLockScreen({
      label: 'パスワード',
      onForgot: forgotPcPassword,
      verify: async (pw) => {
        try { await store.unlockScreen(pw); return true; } catch (e) { return e.message; }
      }
    });
    if (rerender) render({ force: true }); // 読み込めなかった画面を読み直す
  } else {
    await showLockScreen({
      label: 'パスワード',
      asciiOnly: !!(store.passwordIsAscii && store.passwordIsAscii()),
      onForgot: () => forgotIphonePassword(store),
      verify: async (pw) => ((await store.verifyPassphrase(pw)) ? true : 'パスワードが違います')
    });
  }
  if (idleWatcher) idleWatcher.reset();
}

/**
 * iPhone版: 同じ端末の別の画面（タブ）での変更を知らせる（store-local.js の BroadcastChannel）。
 * 古い内容のまま保存すると拒否されるため、開き直してもらう。
 */
function watchOtherTabs(store) {
  if (!store.onExternalChange) return;
  let shown = false;
  store.onExternalChange((msg) => {
    if (shown) return;
    if (msg.type === 'key-changed') {
      shown = true;
      const body = document.createElement('p');
      body.textContent = '別の画面でパスワード（または暗号化の設定）が変更されました。この画面のままでは保存できないため、開き直してください。';
      openDialog({
        title: '開き直してください',
        bodyNode: body,
        actions: [
          { label: 'あとで', onClick: () => { shown = false; } },
          { label: '開き直す', primary: true, onClick: () => location.reload() }
        ],
        onClose: () => { shown = false; }
      });
    } else if (msg.type === 'saved') {
      shown = true;
      showToast('別の画面でデータが更新されました。開き直してください（このままでは保存できません）', 'error');
      setTimeout(() => { shown = false; }, 8000);
    }
  });
}

/** 自動ロックの準備（起動時と、設定を変えたとき） */
async function setupLock() {
  const store = state.store;
  let minutes = 0;
  if (store.lockStatus) {
    try {
      const st = await store.lockStatus();
      minutes = st.enabled ? st.autoLockMinutes : 0;
    } catch (e) { return; }
  } else if (store.verifyPassphrase && (await store.hasPassphrase())) {
    minutes = store.getAutoLockMinutes();
  }
  if (idleWatcher) { idleWatcher.setMinutes(minutes); return; }
  idleWatcher = new IdleWatcher({
    minutes,
    onIdle: () => lockNow(),
    // PC: 操作があったことをサーバーに伝える（サーバー側の自動ロックまでの時間を延ばす）
    onActivity: () => { if (store.pingLock && idleWatcher && idleWatcher.minutes) store.pingLock().catch(() => {}); }
  });
}

/**
 * iPhone版のOneDrive自動同期を始める（DESIGN.md §14）。Microsoftのログイン画面から戻ったところなら、先にログインを仕上げる。
 * 同期するのは: 開いたとき・保存の数秒後・前面に戻ったとき・5分ごと。
 */
async function startAutoSync(store) {
  const [{ AutoSync }, od] = await Promise.all([import('./autosync.js'), import('./util/onedrive.js')]);
  const cb = od.pendingCallback();
  if (cb) {
    try {
      const tok = await od.finishLogin(cb);
      await store.setOd({ ...tok, needLogin: false, lastError: '' });
      showToast('OneDriveに接続しました。自動同期を始めます', 'success');
    } catch (e) {
      showToast(String(e.message || e), 'error');
    }
  }
  const sync = new AutoSync(store, {
    onStatus: (s, r) => {
      if (r && r.imported) showToast('PCの最新データを読み込みました', 'info');
      if (s.needLogin) document.dispatchEvent(new CustomEvent('lm-sync-status'));
    }
  });
  state.autosync = sync;
  store.onChange(() => sync.soon());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync.soon(500); });
  setInterval(() => { if (document.visibilityState === 'visible') sync.run(); }, 5 * 60 * 1000);
  sync.soon(1000);
}

/**
 * PC版: 開いたままの画面が古い版のままにならないようにする。
 * アプリの更新・再起動の後、サーバーの版（/api/meta）と画面の版（version.js）が違えば読み直す。
 * 画面に戻ったときと5分ごとに確認。未保存の入力があるときは読み直さず知らせるだけ。
 * 同じ組み合わせで読み直すのは1回だけ（本体を取り込んだのに再起動していないとき等に、読み直しを繰り返さないため）。
 */
function watchServerVersion(store) {
  if (appMode() === 'pages' || typeof store.meta !== 'function') return;
  let told = false;
  const check = async () => {
    let m;
    try { m = await store.meta(); } catch (e) { return; }
    const serverVersion = m && m.appVersion;
    if (!serverVersion || serverVersion === APP_VERSION) return;
    const key = `lm-version-reload:${APP_VERSION}->${serverVersion}`;
    if (sessionStorage.getItem(key)) return;
    const unsaved = hasDirtyForm() || (typeof state.currentUnsavedCheck === 'function' && state.currentUnsavedCheck());
    if (unsaved) {
      if (!told) showToast('アプリが新しい版になりました。保存後に画面を読み込み直すと反映されます', 'info');
      told = true;
      return;
    }
    sessionStorage.setItem(key, '1');
    location.reload();
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.addEventListener('focus', () => check());
  setInterval(() => { if (document.visibilityState === 'visible') check(); }, 5 * 60 * 1000);
  check();
}

// PC版にはToDo一覧への入口を置かない（ToDoは Dashboard で扱う。業務アプリ統合 §7.1・C2）。
// iPhone版は、PCに届かないときでも読めるよう、読むだけの一覧を残す。
function hidePcTodoNav() {
  if (isPhone()) return;
  document.querySelectorAll('[data-hash="#/todos"]').forEach((a) => (a.closest('li') || a).remove());
}

// ---------------- 読むだけの写し（Tailscale版でPCにつながらないとき） ----------------
// 検索・絞り込み・画面の移動に使うものは残し、それ以外の入力と操作のボタンを止める
const READ_ONLY_KEEP = 'input[type="search"], #globalSearchInput, .chip, .chip *, .btn-link, a, [data-nav], select:not(form select)';

export function disableEditing(root) {
  if (!root) return;
  root.querySelectorAll('input, textarea, select, button').forEach((node) => {
    if (node.matches(READ_ONLY_KEEP)) return;
    node.disabled = true;
  });
}

function showReadOnlyBanner(store) {
  document.body.classList.add('read-only');
  let bar = document.getElementById('readOnlyBanner');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'readOnlyBanner';
    bar.className = 'read-only-banner';
    bar.setAttribute('role', 'status');
    const header = document.querySelector('.app-header');
    if (header) header.insertAdjacentElement('afterend', bar);
    else document.body.prepend(bar);
  }
  bar.textContent = backupLabel(store.savedAt);
}

// 前面に戻ったときと30秒ごとにPCを試し、つながったら最新に読み直す
function watchReconnect() {
  let busy = false;
  const tryOnce = async () => {
    if (busy || document.visibilityState !== 'visible') return;
    busy = true;
    try {
      const res = await fetch('./api/meta', { signal: AbortSignal.timeout(metaWaitMs('tailnet')), cache: 'no-store' });
      if (res && res.ok) location.reload();
    } catch (e) { /* まだつながらない */ }
    busy = false;
  };
  document.addEventListener('visibilitychange', tryOnce);
  setInterval(tryOnce, 30 * 1000);
}

function showNoBackup(message) {
  viewRoot.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'error-state';
  box.setAttribute('role', 'alert');
  box.textContent = message;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'btn btn-primary';
  retry.style.marginTop = '12px';
  retry.textContent = 'もう一度試す';
  retry.addEventListener('click', () => location.reload());
  box.appendChild(document.createElement('br'));
  box.appendChild(retry);
  viewRoot.appendChild(box);
}

// 古い GitHub Pages 版で開いたら、移行の案内を出す（閉じるボタンなし）
const PAGES_NOTICE = 'CMSは LEX Home から開く形に移りました。送り残しが無いことを確かめてから（ホームの「要対応」に何も出ていなければ大丈夫です）、このアイコンは消してください。';
function showPagesNotice() {
  if (appMode() !== 'pages' || document.getElementById('pagesNotice')) return;
  const bar = document.createElement('div');
  bar.id = 'pagesNotice';
  bar.className = 'read-only-banner';
  bar.setAttribute('role', 'status');
  bar.textContent = PAGES_NOTICE;
  const header = document.querySelector('.app-header');
  if (header) header.insertAdjacentElement('afterend', bar);
}

async function bootstrap() {
  viewRoot.innerHTML = '<div class="loading-state">読み込み中…</div>';
  showPagesNotice();
  hidePcTodoNav();
  wireNav();
  wireHeader();
  wireSearch();

  try {
    state.store = await getStore();
  } catch (err) {
    console.error('store init failed', err);
    if (err && err.code === 'no-backup') {
      showNoBackup(err.message);
      watchReconnect();
      await registerServiceWorkerIfNeeded();
      return;
    }
    viewRoot.innerHTML = `<div class="error-state">データの読み込みに失敗しました: ${(err && err.message) || err}</div>`;
    return;
  }
  const readOnly = !!(state.store.capabilities && state.store.capabilities.readOnly);
  if (readOnly) {
    showReadOnlyBanner(state.store);
    watchReconnect();
    // 後から描かれる入力欄（2列表示の詳細・開き閉じする欄など）も止める
    new MutationObserver(() => disableEditing(viewRoot)).observe(viewRoot, { childList: true, subtree: true });
  }

  if (typeof state.store.isLocked === 'function' && state.store.isLocked()) {
    await unlockLoop(state.store);
  }
  // PC版: 画面ロックが設定されていて未解除なら、先にパスワードを聞く
  if (state.store.lockStatus) {
    try {
      const st = await state.store.lockStatus();
      if (st.enabled && !st.unlocked) {
        viewRoot.innerHTML = '';
        await lockNow({ serverAlreadyLocked: true, rerender: false });
      }
    } catch (e) { /* 古いサーバー等: ロックなしとして続ける */ }
    window.addEventListener('lm-locked', () => { if (!isLockShown()) lockNow({ serverAlreadyLocked: true }); });
  }
  await setupLock();
  watchOtherTabs(state.store);
  watchServerVersion(state.store);

  await refreshData();

  if (typeof state.store.onChange === 'function') {
    state.store.onChange(async () => {
      const prevStamp = JSON.stringify(state.data);
      await refreshData();
      if (JSON.stringify(state.data) !== prevStamp) {
        // 編集中なら画面を差し替えず知らせるだけ（入力内容を守る）
        if (hasDirtyForm() || (typeof state.currentUnsavedCheck === 'function' && state.currentUnsavedCheck())) {
          showToast('他の端末でデータが更新されました。保存時に自動で統合されます', 'info');
        } else {
          render({ force: true });
        }
      }
    });
  }

  await registerServiceWorkerIfNeeded();
  if (state.store.getOd) await startAutoSync(state.store);

  window.addEventListener('hashchange', render);
  if (!location.hash) {
    location.hash = '#/home';
  } else {
    render();
  }
}

document.addEventListener('DOMContentLoaded', bootstrap);
