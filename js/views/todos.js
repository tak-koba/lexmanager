// LexManager 4 - ToDo一覧（読むだけ。業務アプリ統合 設計書 §7.1・C2）
// ToDoの追加・編集・完了は Dashboard（秘書ダッシュボード）で行う。
// iPhone版だけ、PCに届かないとき（圏外・PCの再起動中など）でも読めるよう、PCから読み込んだToDoを一覧で見せる。
// PC版にはこの画面への入口を置かない（URLで来たときは Dashboard への案内だけ出す）。
// 列はThunderbird「要返信orタスク」に合わせる（済｜期限｜依頼者｜案件｜タスク・詳細。案件ごとのまとまり）。
import { el, clear } from '../ui/dom.js';
import { sortByKana, todoViewRow, dashboardUrl } from './_shared.js';
import { isPhone } from '../mode.js';

// 絞込・並び順は画面移動しても保持する（モジュール変数）
const persisted = { statusFilter: 'open', deadlineFilter: 'all', groupSort: 'deadline' };

/** 一覧の上に置く Dashboard への入口（追加・完了はそちらで） */
function dashboardBanner(ctx) {
  return el('div', { class: 'todo-dashboard-link' }, [
    el('span', {}, '追加・完了は Dashboard で'),
    el('a', { class: 'btn btn-primary', href: dashboardUrl(ctx) }, 'Dashboardを開く')
  ]);
}

export async function render(container, params, ctx) {
  clear(container);
  container.appendChild(dashboardBanner(ctx));
  if (!ctx.caps.local && !isPhone()) {
    container.appendChild(el('p', { class: 'text-muted' }, 'ToDoの一覧・追加・編集・完了は Dashboard に移りました。'));
    return;
  }
  const state = persisted;

  const chipRow = el('div', { class: 'chip-row' });
  makeChipGroup(chipRow, [
    { value: 'open', label: '未完了' },
    { value: 'done', label: '完了' },
    { value: 'all', label: 'すべて' }
  ], state.statusFilter, (v) => { state.statusFilter = v; renderList(); });
  makeChipGroup(chipRow, [
    { value: 'all', label: '期限すべて' },
    { value: 'with', label: '期限あり' },
    { value: 'without', label: '期限なし' }
  ], state.deadlineFilter, (v) => { state.deadlineFilter = v; renderList(); });
  makeChipGroup(chipRow, [
    { value: 'deadline', label: '期限の近い順' },
    { value: 'case', label: '案件名順' }
  ], state.groupSort, (v) => { state.groupSort = v; renderList(); });
  container.appendChild(chipRow);

  const listBox = el('div', { class: 'list-box' });
  listBox.appendChild(el('p', { class: 'text-muted' }, '読み込み中…'));
  container.appendChild(listBox);

  let todos = [];
  let cases = [];
  let clients = [];
  try {
    const all = await ctx.store.all();
    todos = all.todos || [];
    cases = all.cases || [];
    clients = all.clients || [];
  } catch (e) {
    clear(listBox);
    listBox.appendChild(el('p', { class: 'text-error' }, '取得に失敗しました: ' + e.message));
    return;
  }
  const caseById = new Map(cases.map((c) => [c.id, c]));
  const clientById = new Map(clients.map((c) => [c.id, c]));

  function groupKeyOf(t) {
    if (t.caseId && caseById.has(t.caseId)) return `c:${t.caseId}`;
    if ((t.caseLabel || '').trim()) return `l:${t.caseLabel.trim()}`;
    return 'none';
  }

  function groupInfo(key) {
    if (key.startsWith('c:')) {
      const c = caseById.get(key.slice(2));
      return { name: (c && c.caseName) || '(無題の案件)', caseObj: c };
    }
    if (key.startsWith('l:')) return { name: key.slice(2), caseObj: null };
    return { name: '案件なし', caseObj: null };
  }

  function renderList() {
    clear(listBox);
    const filtered = todos.filter((t) => {
      if (state.statusFilter === 'open' && t.done) return false;
      if (state.statusFilter === 'done' && !t.done) return false;
      if (state.deadlineFilter === 'with' && !t.deadline) return false;
      if (state.deadlineFilter === 'without' && t.deadline) return false;
      return true;
    });
    const groups = new Map();
    for (const t of filtered) {
      const k = groupKeyOf(t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    if (!groups.size) {
      listBox.appendChild(el('p', { class: 'text-muted' }, '該当するToDoはありません'));
      return;
    }
    const byDeadline = (a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999');
    let entries = [...groups.entries()].map(([key, items]) => ({ key, items: items.sort(byDeadline), ...groupInfo(key) }));
    if (state.groupSort === 'case') {
      entries = sortByKana(entries, (g) => (g.key === 'none' ? '' : g.name));
    } else {
      const first = (g) => (g.items[0] && g.items[0].deadline) || '9999';
      entries.sort((a, b) => first(a).localeCompare(first(b)));
    }
    const board = el('div', { class: 'todo-board' });
    board.appendChild(el('div', { class: 'todo-item todo-item-wc todo-item-header', 'aria-hidden': 'true' }, [
      el('div', { class: 'todo-item-check' }, '済'), el('div', { class: 'todo-item-deadline' }, '期限'),
      el('div', { class: 'todo-item-requester' }, '依頼者'), el('div', { class: 'todo-item-case' }, '案件'),
      el('div', { class: 'todo-item-body' }, 'タスク・詳細')
    ]));
    for (const g of entries) {
      const titleNode = g.caseObj
        ? el('a', { href: `#/cases/${g.caseObj.id}`, class: 'todo-group-title' }, g.name)
        : el('span', { class: 'todo-group-title' }, g.name);
      const section = el('section', { class: 'todo-group' });
      section.appendChild(el('div', { class: 'todo-group-head' }, [
        el('div', { class: 'todo-group-name' }, [titleNode, el('span', { class: 'text-muted todo-group-count' }, `${g.items.length}件`)])
      ]));
      const list = el('div', { class: 'todo-items' });
      for (const t of g.items) list.appendChild(todoViewRow(ctx, t, { caseById, clientById, showCase: true, readOnly: true }));
      section.appendChild(list);
      board.appendChild(section);
    }
    listBox.appendChild(board);
  }

  renderList();
}

function makeChipGroup(container, options, initial, onChange) {
  const wrap = el('div', { class: 'chip-group' });
  let current = initial;
  const buttons = options.map((opt) => {
    const btn = el('button', {
      type: 'button',
      class: ['chip', opt.value === initial ? 'chip-active' : ''],
      onClick: () => {
        current = opt.value;
        buttons.forEach((b, i) => b.classList.toggle('chip-active', options[i].value === current));
        onChange(current);
      }
    }, opt.label);
    wrap.appendChild(btn);
    return btn;
  });
  container.appendChild(wrap);
  return wrap;
}
