/* ==========================================================================
   Tally — Task Manager · script.js  (PHASE 2 + 3 + 4)
   - Cartelle (CRUD) + sidebar + pagine cartella con progresso dedicato
   - Export/Import JSON con anteprima e dedup
   - Bridge notifiche native (WKScriptMessage "tallyBridge")
   Compatibile con dati Fase 1 (v3). Nessun dato esistente perso.
   ========================================================================== */
(function () {
  'use strict';

  /* ============================================================
     0 · COSTANTI
     ============================================================ */
  const STORAGE_KEY = 'tally.tasks.v3';
  const FOLDERS_KEY = 'tally.folders.v1';
  const THEME_KEY = 'tally.theme';
  const THEME_COLOR_KEY = 'tally.themeColor';
  const EXPORT_VERSION = 1;
  const IS_MOBILE = () => window.innerWidth <= 768;
  // Palette colori auto-assegnati alle cartelle
  const FOLDER_COLORS = ['#30d158','#0a84ff','#ff9f0a','#ff375f','#5e5ce6','#30b0c7','#bf5af2','#ff6961'];
  // Tema colore predefinito (coppia: accento + accento hover)
  const THEME_PRESETS = [
    { id:'green',  name:'Verde',     accent:'#30d158', accentHi:'#28a745', ring:'#30d158' },
    { id:'blue',   name:'Blu',       accent:'#0a84ff', accentHi:'#0066cc', ring:'#0a84ff' },
    { id:'purple', name:'Viola',     accent:'#5e5ce6', accentHi:'#4237c8', ring:'#5e5ce6' },
    { id:'orange', name:'Arancione', accent:'#ff9f0a', accentHi:'#e08000', ring:'#ff9f0a' },
    { id:'pink',   name:'Rosa',      accent:'#ff375f', accentHi:'#d11e44', ring:'#ff375f' },
    { id:'teal',   name:'Turchese',  accent:'#30b0c7', accentHi:'#1d8ca0', ring:'#30b0c7' },
  ];

  /* ============================================================
     1 · DOM refs
     ============================================================ */
  const $ = (s) => document.querySelector(s);
  const el = {
    // form / list
    form: $('#taskForm'),
    input: $('#taskInput'),
    moreFields: $('#moreFields'),
    list: $('#taskList'),
    empty: $('#empty'),
    emptyTitle: $('#emptyTitle'),
    emptySub: $('#emptySub'),
    search: $('#searchInput'),
    filters: $('#filters'),
    sortGroup: document.querySelector('.toolbar-sort'),
    clearDone: $('#clearDone'),
    themeToggle: $('#themeToggle'),
    count: $('#count'),
    topbarTitle: $('#topbarTitle'),
    // editor
    editor: $('#taskEditor'),
    editorTitle: $('#editorTitle'),
    editorClose: $('#editorClose'),
    editorCancel: $('#editorCancel'),
    editTitle: $('#editTitle'),
    editTime: $('#editTime'),
    editNotes: $('#editNotes'),
    editFolder: $('#editFolder'),
    editorSave: $('#editorSave'),
    // progress
    progressFill: $('#progressFill'),
    progressTrack: document.querySelector('.progress-track'),
    heroDone: $('#heroDone'),
    heroTotal: $('#heroTotal'),
    heroGreeting: $('#heroGreeting'),
    // overlays
    toast: $('#toast'),
    undo: $('#undo'),
    // sidebar
    sidebar: $('#sidebar'),
    backdrop: $('#backdrop'),
    menuToggle: $('#menuToggle'),
    addFolder: $('#addFolder'),
    folderList: $('#folderList'),
    navAll: document.querySelector('.nav-item[data-view=all]'),
    // export / import
    exportBtn: $('#exportBtn'),
    importBtn: $('#importBtn'),
    importFile: $('#importFile'),
    exportModal: $('#exportModal'),
    importModal: $('#importModal'),
    modal: $('#modal'),
    modalTitle: $('#modalTitle'),
    modalBody: $('#modalBody'),
    modalActions: $('#modalActions'),
    // theme picker
    themeCustomBtn: $('#themeCustomBtn'),
    themeToggleSidebar: $('#themeToggleSidebar'),
    themeModal: $('#themeModal'),
    themeSwatches: $('#themeSwatches'),
    themeResetBtn: $('#themeResetBtn'),
    themeDoneBtn: $('#themeDoneBtn'),
  };
  const filterButtons = document.querySelectorAll('.pill');
  const sortButtons = document.querySelectorAll('.pill-sm');

  /* ============================================================
     2 · UTILS
     ============================================================ */
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const pickColor = (i) => FOLDER_COLORS[i % FOLDER_COLORS.length];

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) for (const k in props) {
      const v = props[k];
      if (k === 'class') node.className = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v != null) node.setAttribute(k, v);
    }
    for (const c of children) {
      if (c == null || c === false) continue;
      node.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  const escapeHtml = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  const formatDate = (ts) => new Date(ts).toLocaleDateString('it-IT', {day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});

  const debounce = (fn, ms=180) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  const normalizeTask = (t) => ({
    id: t.id, text: t.text, done: !!t.done, at: t.at ?? Date.now(),
    time: typeof t.time === 'string' && /^\d{2}:\d{2}$/.test(t.time) ? t.time : null,
    notes: typeof t.notes === 'string' && t.notes.trim() ? t.notes : null,
    folderId: typeof t.folderId === 'string' ? t.folderId : null,
    editedAt: t.editedAt ?? null,
  });

  /* ============================================================
     3 · STORE
     ============================================================ */
  const store = {
    tasks: [],
    folders: [],
    view: { type: 'all', folderId: null },  // 'all' | 'folder'
    filter: 'all',
    sort: 'created',
    query: '',
    subs: [],
    subscribe(fn) { this.subs.push(fn); },
    notify() { this.subs.forEach((fn) => fn(this)); },

    /* task mutations */
    add(text, opts={}) {
      const t = text.trim();
      if (!t) return;
      // Se siamo in vista cartella, assegna automaticamente
      const folderId = opts.folderId !== undefined ? opts.folderId
                     : (this.view.type === 'folder' ? this.view.folderId : null);
      this.tasks.unshift({ id: uid(), text: t, done: false, at: Date.now(),
        time: opts.time || null, notes: opts.notes || null, folderId: folderId || null, editedAt: null });
      this.notify();
    },
    toggle(id) {
      const t = this.tasks.find((t) => t.id === id);
      if (t) { t.done = !t.done; this.notify(); }
    },
    update(id, patch) {
      const t = this.tasks.find((t) => t.id === id);
      if (!t) return;
      if ('text' in patch) t.text = String(patch.text).trim() || t.text;
      if ('time' in patch) t.time = patch.time || null;
      if ('notes' in patch) t.notes = (patch.notes && patch.notes.trim()) ? patch.notes.trim() : null;
      if ('folderId' in patch) t.folderId = patch.folderId || null;
      t.editedAt = Date.now();
      this.notify();
    },
    remove(id) {
      const i = this.tasks.findIndex((t) => t.id === id);
      if (i > -1) { const [r] = this.tasks.splice(i, 1); this.notify(); return r; }
    },
    restore(task, index) { this.tasks.splice(index, 0, task); this.notify(); },
    clearDone() {
      // Rimuove solo le fatte della VISTA CORRENTE (tutte o cartella)
      const inView = (t) => this.view.type === 'all' ? true : t.folderId === this.view.folderId;
      const removed = this.tasks.filter((t) => t.done && inView(t));
      if (!removed.length) return null;
      this.tasks = this.tasks.filter((t) => !(t.done && inView(t)));
      this.notify();
      return removed;
    },
    setFilter(f) { this.filter = f; this.notify(); },
    setSort(s) { this.sort = s; this.notify(); },
    setQuery(q) { this.query = q; this.notify(); },
    setView(type, folderId=null) { this.view = { type, folderId }; this.filter='all'; this.notify(); },

    /* folder mutations */
    addFolder(name) {
      const n = name.trim();
      if (!n) return null;
      const f = { id: uid(), name: n, color: pickColor(this.folders.length), createdAt: Date.now() };
      this.folders.push(f);
      this.notify();
      return f;
    },
    renameFolder(id, name) {
      const f = this.folders.find((f) => f.id === id);
      if (f) { f.name = name.trim() || f.name; this.notify(); }
    },
    /** Elimina cartella. mode: 'move' (sposta task in tutte) | 'delete' (elimina task). */
    deleteFolder(id, mode='move') {
      this.folders = this.folders.filter((f) => f.id !== id);
      if (mode === 'delete') {
        this.tasks = this.tasks.filter((t) => t.folderId !== id);
      } else {
        this.tasks.forEach((t) => { if (t.folderId === id) t.folderId = null; });
      }
      if (this.view.type === 'folder' && this.view.folderId === id) this.setView('all');
      this.notify();
    },

    /* derived */
    /** Scope: le task considerate per la vista corrente. */
    scopeTasks() {
      return this.view.type === 'folder'
        ? this.tasks.filter((t) => t.folderId === this.view.folderId)
        : this.tasks;
    },
    visible() {
      const q = this.query.trim().toLowerCase();
      let out = this.scopeTasks().filter((t) =>
        (this.filter === 'all' || (this.filter==='active'&&!t.done) || (this.filter==='done'&&t.done)) &&
        (!q || t.text.toLowerCase().includes(q))
      );
      return sortTasks(out, this.sort);
    },
    stats() {
      const arr = this.scopeTasks();
      const total = arr.length;
      const done = arr.filter((t) => t.done).length;
      return { total, done, active: total - done, pct: total ? Math.round((done/total)*100) : 0 };
    },
    folderName(id) { const f = this.folders.find((f) => f.id === id); return f ? f.name : null; },
    folderById(id) { return this.folders.find((f) => f.id === id); },
    taskCountInFolder(id) { return this.tasks.filter((t) => t.folderId === id).length; },
  };

  function sortTasks(arr, mode) {
    const c = arr.slice();
    if (mode === 'time') c.sort((a,b) => {
      const cmp = (x,y) => x.time&&y.time ? x.time.localeCompare(y.time) : x.time ? -1 : y.time ? 1 : (y.at-a.at);
      return cmp(a,b);
    });
    else if (mode === 'status') c.sort((a,b) => (a.done===b.done ? b.at-a.at : a.done?1:-1));
    else c.sort((a,b) => b.at-a.at);
    return c;
  }

  /* ============================================================
     4 · STORAGE (tasks + folders)
     ============================================================ */
  const Storage = {
    loadTasks() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const p = JSON.parse(raw);
        return Array.isArray(p) ? p.filter(t => t && typeof t.id==='string' && typeof t.text==='string' && typeof t.done==='boolean').map(normalizeTask) : [];
      } catch { return []; }
    },
    saveTasks(list) { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch { showToast('Salvataggio non riuscito'); } },
    loadFolders() {
      try {
        const raw = localStorage.getItem(FOLDERS_KEY);
        if (!raw) return [];
        const p = JSON.parse(raw);
        return Array.isArray(p) ? p.filter(f => f && typeof f.id==='string' && typeof f.name==='string') : [];
      } catch { return []; }
    },
    saveFolders(list) { try { localStorage.setItem(FOLDERS_KEY, JSON.stringify(list)); } catch {} },
    loadTheme() { return localStorage.getItem(THEME_KEY) || preferredTheme(); },
    saveTheme(t) { try { localStorage.setItem(THEME_KEY, t); } catch {} },
    loadThemeColor() { return localStorage.getItem(THEME_COLOR_KEY) || THEME_PRESETS[0].id; },
    saveThemeColor(c) { try { localStorage.setItem(THEME_COLOR_KEY, c); } catch {} },
  };

  function persist() { Storage.saveTasks(store.tasks); Storage.saveFolders(store.folders); }

  /* ============================================================
     5 · THEME
     ============================================================ */
  const preferredTheme = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    el.themeToggle.setAttribute('aria-label', t==='dark' ? 'Passa al tema chiaro' : 'Passa al tema scuro');
    const label = el.themeToggleSidebar.querySelector('.sidebar-theme-label');
    if (label) label.textContent = t==='dark' ? 'Tema chiaro' : 'Tema scuro';
  }
  function toggleTheme() {
    const next = document.documentElement.getAttribute('data-theme')==='dark' ? 'light' : 'dark';
    applyTheme(next); Storage.saveTheme(next);
  }

  /* ---- Theme color presets ---- */
  function applyThemeColor(presetId) {
    const p = THEME_PRESETS.find(x => x.id === presetId) || THEME_PRESETS[0];
    const root = document.documentElement;
    root.style.setProperty('--accent', p.accent);
    root.style.setProperty('--accent-hi', p.accentHi);
    root.style.setProperty('--accent-soft', hexToRgba(p.accent, .14));
    // meta theme-color (browser mobile)
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.setAttribute('content', p.accent);
    Storage.saveThemeColor(p.id);
    renderThemeSwatches();
  }
  function resetThemeColor() {
    applyThemeColor(THEME_PRESETS[0].id);
  }
  function hexToRgba(hex, alpha) {
    const h = hex.replace('#','');
    const r = parseInt(h.substring(0,2),16);
    const g = parseInt(h.substring(2,4),16);
    const b = parseInt(h.substring(4,6),16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  function renderThemeSwatches() {
    const current = Storage.loadThemeColor();
    el.themeSwatches.replaceChildren(...THEME_PRESETS.map(p => {
      const isActive = p.id === current;
      const btn = h('button', {
        type:'button',
        class:'swatch'+(isActive?' is-active':''),
        'data-id': p.id,
        role:'radio',
        'aria-checked': String(isActive),
        'aria-label': p.name,
        title: p.name,
        onclick: () => applyThemeColor(p.id),
      });
      btn.appendChild(h('span', { class:'swatch-circle', style:`background:linear-gradient(135deg, ${p.accent}, ${p.accentHi})` }));
      btn.appendChild(h('span', { class:'swatch-name' }, p.name));
      return btn;
    }));
  }
  function openThemeModal() {
    renderThemeSwatches();
    el.themeModal.hidden = false;
    requestAnimationFrame(() => el.themeModal.classList.add('is-visible'));
  }
  function closeThemeModal() {
    el.themeModal.classList.remove('is-visible');
    setTimeout(() => el.themeModal.hidden = true, 220);
  }

  /* ============================================================
     6 · RENDER
     ============================================================ */
  const ICON_CHECK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>';
  const ICON_CLOCK = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  const ICON_NOTE = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg>';
  const ICON_FOLDER = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  const ICON_EDIT = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>';
  const ICON_RENAME = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>';

  function metaNode(t) {
    const meta = h('div', { class: 'task-meta' });
    meta.append(h('span', { class: 'meta-date' }, formatDate(t.at)));
    if (t.time) meta.append(h('span', { class: 'badge badge-time', html: ICON_CLOCK, title: 'Entro le '+t.time }, ' '+t.time));
    if (t.notes) meta.append(h('span', { class: 'badge badge-note', html: ICON_NOTE, title: t.notes }, ' Note'));
    const fname = store.folderName(t.folderId);
    if (fname) {
      const f = store.folderById(t.folderId);
      meta.append(h('span', { class: 'badge badge-folder', title: 'Cartella: '+fname },
        h('span', { class: 'folder-dot', style: 'background:'+(f?f.color:'var(--primary)') }), ' ' + escapeHtml(fname)));
    }
    return meta;
  }

  function taskNode(t) {
    return h('li', { class: 'task'+(t.done?' is-done':''), 'data-id': t.id },
      h('label', { class: 'check' },
        h('input', { type:'checkbox', checked: t.done?'':null, 'aria-label': t.done?'Segna come non completata':'Segna come completata' }),
        h('span', { class: 'box', html: ICON_CHECK })
      ),
      h('div', { class: 'task-body', role:'button', tabindex:'0', 'aria-label':'Dettagli: '+t.text },
        h('div', { class: 'task-text', html: escapeHtml(t.text) }),
        metaNode(t)
      ),
      h('button', { type:'button', class:'task-edit', 'aria-label':'Modifica: '+t.text, title:'Modifica', html: ICON_EDIT }),
      h('button', { type:'button', class:'del', 'aria-label':'Elimina: '+t.text, html: ICON_DEL })
    );
  }

  function renderList(s) {
    const visible = s.visible();
    const frag = document.createDocumentFragment();
    visible.forEach((t) => frag.append(taskNode(t)));
    el.list.replaceChildren(frag);
    const isEmpty = visible.length === 0;
    el.empty.hidden = !isEmpty;
    el.list.hidden = isEmpty;
    if (isEmpty) updateEmptyMessage(s);
  }

  function updateEmptyMessage(s) {
    const inFolder = s.view.type === 'folder';
    const scopeEmpty = s.scopeTasks().length === 0;
    if (scopeEmpty) {
      el.emptyTitle.textContent = inFolder ? 'Cartella vuota' : 'Lista vuota';
      el.emptySub.textContent = inFolder ? 'Aggiungi la prima attività in questa cartella.' : 'Scrivi qualcosa qui sopra e premi Aggiungi.';
    } else {
      el.emptyTitle.textContent = 'Nessun risultato';
      el.emptySub.textContent = 'Prova a cambiare filtro o ricerca.';
    }
  }

  function renderStats(s) {
    const { total, done, active, pct } = s.stats();
    el.heroDone.textContent = done;
    el.heroTotal.textContent = total;
    // Linear progress bar
    el.progressFill.style.width = pct + '%';
    el.progressTrack.setAttribute('aria-valuenow', pct);

    // Greeting contestuale per cartella o globale
    const inFolder = s.view.type === 'folder';
    const folderName = inFolder ? (s.folderName(s.view.folderId) || 'Cartella') : '';
    if (total === 0) {
      el.heroGreeting.textContent = inFolder ? 'Cartella '+folderName : 'Inizia a pianificare';
    } else if (pct === 100) {
      el.heroGreeting.textContent = inFolder ? 'Completata!' : 'Tutto fatto!';
    } else {
      el.heroGreeting.textContent = active === 1 ? 'Manca poco' : 'In corso';
    }

    // Topbar title
    el.topbarTitle.textContent = inFolder ? folderName : 'Tutte le task';

    // Nav badge count
    el.navAll.querySelector('.nav-badge').textContent = s.tasks.length;
    el.count.textContent = active === 1 ? '1 attività attiva' : `${active} attività attive`;
  }

  function renderFilters(s) {
    filterButtons.forEach((b) => {
      const on = b.dataset.filter === s.filter;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function renderSort(s) {
    sortButtons.forEach((b) => {
      const on = b.dataset.sort === s.sort;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function renderSidebar(s) {
    // Voce "Tutte"
    el.navAll.classList.toggle('is-active', s.view.type === 'all');
    el.navAll.querySelector('.nav-badge').textContent = s.tasks.length;
    // Folder list
    el.folderList.replaceChildren(...s.folders.map((f) => {
      const count = s.taskCountInFolder(f.id);
      const isActive = s.view.type === 'folder' && s.view.folderId === f.id;
      return h('li', { class: 'folder-item'+(isActive?' is-active':''), 'data-id': f.id, role:'button', tabindex:'0' },
        h('span', { class: 'folder-dot', style: 'background:'+f.color }),
        h('span', { title: f.name }, f.name),
        h('span', { class: 'folder-count' }, count),
        h('span', { class: 'folder-actions' },
          h('button', { type:'button', class:'folder-act-btn', 'aria-label':'Rinomina', title:'Rinomina', html: ICON_RENAME, onclick: (e)=>{e.stopPropagation(); renameFolderPrompt(f);} }),
          h('button', { type:'button', class:'folder-act-btn', 'aria-label':'Elimina', title:'Elimina', html: ICON_TRASH, onclick: (e)=>{e.stopPropagation(); deleteFolderPrompt(f);} })
        )
      );
    }));
    // Aggiorna select cartella nell'editor
    syncFolderSelects();
  }

  /** Sincronizza i <select> cartella con lo store. */
  function syncFolderSelects() {
    const opts = '<option value="">— Nessuna —</option>' +
      store.folders.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('');
    el.editFolder.innerHTML = opts;
    // Mantiene valore selezionato se valido
  }

  /* ============================================================
     7 · TOAST & UNDO
     ============================================================ */
  let toastTimer;
  function showToast(msg) {
    clearTimeout(toastTimer);
    el.toast.textContent = msg;
    el.toast.hidden = false;
    void el.toast.offsetWidth;
    el.toast.classList.add('is-visible');
    toastTimer = setTimeout(() => { el.toast.classList.remove('is-visible'); setTimeout(() => el.toast.hidden = true, 280); }, 2000);
  }
  let undoTimer;
  function showUndo(task, originalIndex) {
    clearTimeout(undoTimer);
    el.undo.hidden = false;
    void el.undo.offsetWidth;
    if (!el.undo.childNodes.length) el.undo.append(h('span',{class:'undo-msg'}), h('button',{class:'undo-btn',type:'button'},'Annulla'));
    el.undo.querySelector('.undo-msg').textContent = 'Attività eliminata';
    el.undo.querySelector('.undo-btn').onclick = () => {
      store.restore(task, originalIndex); hideUndo(); persist(); showToast('Attività ripristinata');
    };
    el.undo.classList.add('is-visible');
    undoTimer = setTimeout(hideUndo, 5000);
  }
  function hideUndo() { clearTimeout(undoTimer); el.undo.classList.remove('is-visible'); setTimeout(() => el.undo.hidden = true, 280); }

  /* ============================================================
     8 · MODAL (generico per conferme)
     ============================================================ */
  function showModal(title, bodyHTML, actions) {
    el.modalTitle.textContent = title;
    el.modalBody.innerHTML = bodyHTML;
    el.modalActions.replaceChildren(...actions.map(a => h('button', { class: a.class || 'editor-btn-secondary', type:'button', onclick: () => { if (a.onClick) a.onClick(); hideModal(); } }, a.label)));
    el.modal.hidden = false;
    requestAnimationFrame(() => el.modal.classList.add('is-visible'));
  }
  function hideModal() { el.modal.classList.remove('is-visible'); setTimeout(() => el.modal.hidden = true, 220); }

  /* ============================================================
     9 · SIDEBAR
     ============================================================ */
  function openSidebar() {
    if (!IS_MOBILE()) return;
    el.sidebar.classList.add('is-open');
    el.sidebar.setAttribute('aria-hidden', 'false');
    el.backdrop.hidden = false;
    requestAnimationFrame(() => el.backdrop.classList.add('is-visible'));
  }
  function closeSidebar() {
    el.sidebar.classList.remove('is-open');
    el.sidebar.setAttribute('aria-hidden', 'true');
    el.backdrop.classList.remove('is-visible');
    setTimeout(() => el.backdrop.hidden = true, 250);
  }

  function createFolderPrompt() {
    showModal('Nuova cartella',
      '<label style="display:block"><span style="display:block;font-size:.78rem;color:var(--text-mute);margin-bottom:6px">Nome cartella</span><input id="newFolderName" type="text" class="editor-input" maxlength="60" placeholder="es. Lavoro" style="width:100%"/></label>',
      [
        { label:'Annulla', class:'editor-btn-secondary' },
        { label:'Crea', class:'editor-btn-primary', onClick: () => {
          const input = document.getElementById('newFolderName');
          const f = store.addFolder(input.value);
          if (f) { persist(); showToast('Cartella creata'); store.setView('folder', f.id); closeSidebar(); }
          else showToast('Nome non valido');
        } },
      ]);
    setTimeout(() => { const i = document.getElementById('newFolderName'); if (i) { i.focus(); i.addEventListener('keydown', (e) => { if (e.key==='Enter') document.querySelector('.modal-actions .editor-btn-primary').click(); }); } }, 50);
  }

  function renameFolderPrompt(folder) {
    showModal('Rinomina cartella',
      '<label style="display:block"><span style="display:block;font-size:.78rem;color:var(--text-mute);margin-bottom:6px">Nuovo nome</span><input id="renameFolderName" type="text" class="editor-input" maxlength="60" value="'+escapeHtml(folder.name)+'" style="width:100%"/></label>',
      [
        { label:'Annulla', class:'editor-btn-secondary' },
        { label:'Salva', class:'editor-btn-primary', onClick: () => {
          const v = document.getElementById('renameFolderName').value;
          store.renameFolder(folder.id, v); persist(); showToast('Cartella rinominata');
        } },
      ]);
    setTimeout(() => { const i = document.getElementById('renameFolderName'); if (i) { i.focus(); i.select(); i.addEventListener('keydown', (e) => { if (e.key==='Enter') document.querySelector('.modal-actions .editor-btn-primary').click(); }); } }, 50);
  }

  function deleteFolderPrompt(folder) {
    const count = store.taskCountInFolder(folder.id);
    showModal('Elimina cartella',
      '<p style="margin-bottom:10px">Stai eliminando <strong>'+escapeHtml(folder.name)+'</strong>'+(count?(' con <strong>'+count+'</strong> attività'):'')+'.</p>'+
      (count ? '<div style="display:flex;flex-direction:column;gap:8px"><label class="radio-row"><input type="radio" name="delMode" value="move" checked><span>Sposta le task in "Tutte le task"</span></label><label class="radio-row"><input type="radio" name="delMode" value="delete"><span>Elimina anche le task</span></label></div>' : ''),
      [
        { label:'Annulla', class:'editor-btn-secondary' },
        { label:'Elimina cartella', class:'editor-btn-primary', onClick: () => {
          const mode = document.querySelector('input[name=delMode]:checked');
          store.deleteFolder(folder.id, mode ? mode.value : 'move');
          persist(); showToast('Cartella eliminata');
        } },
      ]);
  }

  /* ============================================================
     10 · EDITOR
     ============================================================ */
  let editingId = null;
  function openEditor(id=null) {
    editingId = id;
    if (id) {
      const t = store.tasks.find((x) => x.id === id);
      if (!t) return;
      el.editorTitle.textContent = 'Modifica attività';
      el.editTitle.value = t.text;
      el.editTime.value = t.time || '';
      el.editNotes.value = t.notes || '';
      el.editFolder.value = t.folderId || '';
    } else {
      el.editorTitle.textContent = 'Nuova attività';
      el.editTitle.value = el.input.value;
      el.editTime.value = '';
      el.editNotes.value = '';
      el.editFolder.value = store.view.type === 'folder' ? store.view.folderId : '';
    }
    el.editor.hidden = false;
    setTimeout(() => el.editTitle.focus(), 30);
  }
  function closeEditor() { editingId = null; el.editor.hidden = true; }

  function submitFromForm() {
    // Se l'editor è aperto, usa i suoi campi; altrimenti solo titolo dall'input principale
    const editorOpen = !el.editor.hidden;
    const text = editorOpen ? el.editTitle.value : el.input.value;
    const opts = editorOpen ? {
      time: el.editTime.value || null,
      notes: el.editNotes.value || null,
      folderId: el.editFolder.value || null,
    } : {};
    if (editingId) {
      store.update(editingId, { text, ...opts });
      showToast('Aggiornata');
      closeEditor();
    } else {
      store.add(text, opts);
      showToast('Aggiunta');
      if (editorOpen) closeEditor();
    }
    el.input.value = '';
    el.input.focus();
    persist();
  }

  /* ============================================================
     11 · ACTIONS
     ============================================================ */
  function handleListClick(e) {
    const taskEl = e.target.closest('.task');
    if (!taskEl) return;
    const id = taskEl.dataset.id;
    if (e.target.closest('.del')) {
      taskEl.classList.add('is-out');
      const origIndex = store.tasks.findIndex((t) => t.id === id);
      taskEl.addEventListener('animationend', () => {
        const removed = store.remove(id);
        persist();
        if (removed) showUndo(removed, origIndex);
      }, { once: true });
      return;
    }
    // Click sul checkbox non apre nulla (gestito dal change handler)
    if (e.target.closest('.check')) return;
    // Pulsante Modifica → editor
    if (e.target.closest('.task-edit')) { openEditor(id); return; }
    // Click sul corpo → dettagli
    if (e.target.closest('.task-body')) openDetails(id);
  }
  function handleListKeydown(e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('task-body')) {
      e.preventDefault();
      openDetails(e.target.closest('.task').dataset.id);
    }
  }

  /* ---- Dettagli task (read-only modal) ---- */
  function openDetails(id) {
    const t = store.tasks.find((x) => x.id === id);
    if (!t) return;
    const folder = t.folderId ? store.folderById(t.folderId) : null;
    const folderName = folder ? folder.name : 'Nessuna';
    const statusLabel = t.done ? 'Completata' : 'Attiva';
    const statusClass = t.done ? 'detail-status is-done' : 'detail-status is-active';
    const created = formatDate(t.at);
    const edited = t.editedAt ? formatDate(t.editedAt) : '—';
    const bodyHTML = `
      <div class="details">
        <div class="detail-row">
          <span class="detail-label">Titolo</span>
          <span class="detail-value detail-value-strong">${escapeHtml(t.text)}</span>
        </div>
        <div class="detail-row">
          <span class="detail-label">Stato</span>
          <span class="${statusClass}">${statusLabel}</span>
        </div>
        <div class="detail-row">
          <span class="detail-label">Cartella</span>
          <span class="detail-value">${folder ? `<span class="detail-folder-dot" style="background:${folder.color}"></span>` : ''}${escapeHtml(folderName)}</span>
        </div>
        <div class="detail-row">
          <span class="detail-label">Creata il</span>
          <span class="detail-value detail-value-mono">${escapeHtml(created)}</span>
        </div>
        <div class="detail-row">
          <span class="detail-label">Orario</span>
          <span class="detail-value detail-value-mono">${t.time ? escapeHtml(t.time) : '—'}</span>
        </div>
        <div class="detail-row">
          <span class="detail-label">Ultima modifica</span>
          <span class="detail-value detail-value-mono">${escapeHtml(edited)}</span>
        </div>
        <div class="detail-row detail-row-notes">
          <span class="detail-label">Note</span>
          <span class="detail-value detail-value-notes">${t.notes ? escapeHtml(t.notes) : 'Nessuna nota'}</span>
        </div>
      </div>`;
    showModal('Dettagli attività', bodyHTML, [
      { label:'Chiudi', class:'editor-btn-secondary' },
      { label:'Modifica', class:'editor-btn-primary', onClick: () => { setTimeout(() => openEditor(id), 230); } },
    ]);
  }
  function clearDoneTasks() {
    const removed = store.clearDone();
    if (!removed) { showToast('Nessuna attività completata'); return; }
    persist();
    showToast(`${removed.length} eliminat${removed.length === 1 ? 'a' : 'e'}`);
  }

  /* ============================================================
     12 · EXPORT / IMPORT
     ============================================================ */
  function openExportModal() {
    // Popola select cartelle
    const sel = el.exportModal.querySelector('#expFolder');
    sel.innerHTML = '<option value="">— seleziona —</option>' + store.folders.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('');
    el.exportModal.querySelector('input[value=all]').checked = true;
    toggleExportSelection();
    el.exportModal.hidden = false;
    requestAnimationFrame(() => el.exportModal.classList.add('is-visible'));
    closeSidebar();
  }
  function closeExportModal() { el.exportModal.classList.remove('is-visible'); setTimeout(() => el.exportModal.hidden = true, 220); }
  function toggleExportSelection() {
    const sel = el.exportModal.querySelector('input[name=expScope]:checked').value;
    const wrap = el.exportModal.querySelector('#exportSelection');
    if (sel === 'selection') {
      wrap.hidden = false;
      const ul = el.exportModal.querySelector('#expTaskList');
      ul.replaceChildren(...store.tasks.map((t) =>
        h('li', {},
          h('label', { style:'display:flex;gap:8px;align-items:center' },
            h('input', { type:'checkbox', value: t.id, checked:'' }),
            h('span', { class:'imp-text', html: escapeHtml(t.text) }),
            h('span', { class:'imp-folder' }, store.folderName(t.folderId) || '—')
          )
        )
      ));
    } else { wrap.hidden = true; }
  }
  function doExport() {
    const scope = el.exportModal.querySelector('input[name=expScope]:checked').value;
    let taskIds;
    if (scope === 'all') taskIds = store.tasks.map(t => t.id);
    else if (scope === 'folder') {
      const fid = el.exportModal.querySelector('#expFolder').value;
      if (!fid) { showToast('Seleziona una cartella'); return; }
      taskIds = store.tasks.filter(t => t.folderId === fid).map(t => t.id);
    } else {
      taskIds = Array.from(el.exportModal.querySelectorAll('#expTaskList input:checked')).map(c => c.value);
    }
    const tasks = store.tasks.filter(t => taskIds.includes(t.id));
    const folderIds = [...new Set(tasks.map(t => t.folderId).filter(Boolean))];
    const folders = store.folders.filter(f => folderIds.includes(f.id));
    const data = { app:'Tally', version: EXPORT_VERSION, exportedAt: Date.now(), folders, tasks };
    const json = JSON.stringify(data, null, 2);
    const filename = 'tally-export-' + new Date().toISOString().slice(0,10) + '.json';

    // Bridge nativo (NSSavePanel) se disponibile
    if (window.tallyBridge && window.tallyBridge.saveFile) {
      window.tallyBridge.saveFile(filename, json);
    } else {
      // Fallback web: download blob
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    closeExportModal();
    showToast(`${tasks.length} attività esportate`);
  }

  function openImportFile() {
    el.importFile.click();
    closeSidebar();
  }
  function handleImportFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(ev.target.result);
        if (!data || !Array.isArray(data.tasks)) throw new Error('schema');
        showImportPreview(data);
      } catch {
        showToast('File non valido o danneggiato');
      }
    };
    reader.readAsText(file);
    e.target.value = ''; // reset per riaprire lo stesso file
  }

  function showImportPreview(data) {
    // Identifica duplicati (id già esistenti)
    const existingIds = new Set(store.tasks.map(t => t.id));
    const tasks = data.tasks.filter(t => t && typeof t.id === 'string' && typeof t.text === 'string').map(normalizeTask);
    const folders = Array.isArray(data.folders) ? data.folders.filter(f => f && typeof f.id==='string' && typeof f.name==='string') : [];

    el.importModal.querySelector('#impTaskCount').textContent = tasks.length;
    el.importModal.querySelector('#impFolderCount').textContent = folders.length;
    el.importModal.querySelector('#impAllTasks').checked = true;
    el.importModal.querySelector('#impAllFolders').checked = true;

    const summary = el.importModal.querySelector('#importSummary');
    const newT = tasks.filter(t => !existingIds.has(t.id)).length;
    const dupT = tasks.length - newT;
    summary.innerHTML = `Trovate <strong>${tasks.length}</strong> task (${newT} nuove, ${dupT} già presenti — saltate) e <strong>${folders.length}</strong> cartelle.`;

    el.importModal.querySelector('#impTaskList').replaceChildren(...tasks.map((t) =>
      h('li', {},
        h('label', { style:'display:flex;gap:8px;align-items:center' },
          h('input', { type:'checkbox', value: t.id, checked: existingIds.has(t.id) ? null : '', disabled: existingIds.has(t.id) ? '' : null }),
          h('span', { class:'imp-text', html: escapeHtml(t.text) }),
          existingIds.has(t.id) ? h('span', { class:'imp-dup' }, 'duplicata') : null,
          h('span', { class:'imp-folder' }, store.folderName(t.folderId) || (folders.find(f=>f.id===t.folderId)||{}).name || '—')
        )
      )
    ));
    el.importModal.querySelector('#impFolderList').replaceChildren(...folders.map((f) =>
      h('li', {},
        h('label', { style:'display:flex;gap:8px;align-items:center' },
          h('input', { type:'checkbox', value: f.id, checked:'' }),
          h('span', { class:'imp-text' }, escapeHtml(f.name)),
          h('span', { class:'folder-dot', style:'background:'+(f.color||'var(--primary)') })
        )
      )
    ));

    el.importModal.hidden = false;
    requestAnimationFrame(() => el.importModal.classList.add('is-visible'));
    // Salva data per conferma
    el.importModal._data = { tasks, folders };
  }
  function closeImportModal() { el.importModal.classList.remove('is-visible'); setTimeout(() => el.importModal.hidden = true, 220); }

  function doImport() {
    const { tasks, folders } = el.importModal._data;
    // Cartelle selezionate (tutte o checkbox)
    const allFolders = el.importModal.querySelector('#impAllFolders').checked;
    const folderIds = allFolders ? folders.map(f=>f.id) : Array.from(el.importModal.querySelectorAll('#impFolderList input:checked')).map(c=>c.value);
    // Crea cartelle mancanti
    folders.filter(f => folderIds.includes(f.id)).forEach((f) => {
      if (!store.folders.find(x => x.id === f.id)) {
        store.folders.push({ id: f.id, name: f.name, color: f.color || pickColor(store.folders.length), createdAt: f.createdAt || Date.now() });
      }
    });
    // Task selezionate (tutte nuove o checkbox) — salta duplicati
    const allTasks = el.importModal.querySelector('#impAllTasks').checked;
    const taskIds = allTasks ? tasks.map(t=>t.id) : Array.from(el.importModal.querySelectorAll('#impTaskList input:checked')).map(c=>c.value);
    const existingIds = new Set(store.tasks.map(t => t.id));
    let imported = 0;
    tasks.filter(t => taskIds.includes(t.id) && !existingIds.has(t.id)).forEach((t) => {
      // Se la cartella non è stata importata, de-assegna
      if (t.folderId && !folderIds.includes(t.folderId)) t.folderId = null;
      store.tasks.push(t);
      imported++;
    });
    store.notify();
    persist();
    closeImportModal();
    showToast(`${imported} attività importate`);
  }

  /* ============================================================
     13 · BRIDGE (export/import via Swift WKWebView)
     ============================================================ */
  function notificationsBridge() {
    // Rileva ambiente bridge Swift
    const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tallyBridge;
    if (!bridge) return; // Ambiente browser: niente bridge
    window.tallyBridge = {
      _bridge: bridge,
      saveFile: (name, content) => {
        bridge.postMessage({ type: 'saveFile', name, content });
      },
      openFile: () => {
        bridge.postMessage({ type: 'openFile' });
      },
    };
  }

  /* ============================================================
     14 · EVENT BINDING
     ============================================================ */
  function bindEvents() {
    el.form.addEventListener('submit', (e) => { e.preventDefault(); submitFromForm(); });
    el.moreFields.addEventListener('click', () => { if (el.editor.hidden) openEditor(editingId); });
    el.editorClose.addEventListener('click', closeEditor);
    el.editorCancel.addEventListener('click', closeEditor);
    el.editorSave.addEventListener('click', submitFromForm);

    el.list.addEventListener('click', handleListClick);
    el.list.addEventListener('keydown', handleListKeydown);
    el.list.addEventListener('change', (e) => {
      if (e.target.matches('.check input')) {
        const id = e.target.closest('.task').dataset.id;
        store.toggle(id); persist();
      }
    });

    el.search.addEventListener('input', debounce((e) => store.setQuery(e.target.value), 180));
    el.filters.addEventListener('click', (e) => { const b = e.target.closest('.pill'); if (b) store.setFilter(b.dataset.filter); });
    el.sortGroup.addEventListener('click', (e) => { const b = e.target.closest('.pill-sm'); if (b) store.setSort(b.dataset.sort); });
    el.clearDone.addEventListener('click', clearDoneTasks);
    el.themeToggle.addEventListener('click', toggleTheme);
    el.themeToggleSidebar.addEventListener('click', toggleTheme);

    // Sidebar
    el.menuToggle.addEventListener('click', openSidebar);
    el.backdrop.addEventListener('click', closeSidebar);
    el.addFolder.addEventListener('click', createFolderPrompt);
    el.navAll.addEventListener('click', () => { store.setView('all'); closeSidebar(); });
    el.folderList.addEventListener('click', (e) => {
      const item = e.target.closest('.folder-item');
      if (item && !e.target.closest('.folder-actions')) {
        store.setView('folder', item.dataset.id);
        closeSidebar();
      }
    });
    el.folderList.addEventListener('keydown', (e) => {
      if ((e.key==='Enter'||e.key===' ') && e.target.classList.contains('folder-item')) {
        e.preventDefault(); store.setView('folder', e.target.dataset.id); closeSidebar();
      }
    });

    // Export / Import
    el.exportBtn.addEventListener('click', openExportModal);
    el.themeCustomBtn.addEventListener('click', openThemeModal);
    el.themeResetBtn.addEventListener('click', resetThemeColor);
    el.themeDoneBtn.addEventListener('click', closeThemeModal);
    el.themeModal.addEventListener('click', (e) => { if (e.target === el.themeModal) closeThemeModal(); });
    el.importBtn.addEventListener('click', openImportFile);
    el.importFile.addEventListener('change', handleImportFile);
    el.exportModal.querySelector('#exportScope').addEventListener('change', toggleExportSelection);
    el.exportModal.querySelector('#expCancel').addEventListener('click', closeExportModal);
    el.exportModal.querySelector('#expConfirm').addEventListener('click', doExport);
    el.importModal.querySelector('#impCancel').addEventListener('click', closeImportModal);
    el.importModal.querySelector('#impConfirm').addEventListener('click', doImport);
    // click su backdrop dei modali li chiude
    [el.exportModal, el.importModal].forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.classList.contains('export')||closeImportModal()||closeExportModal(); }));


    // Keyboard
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') { e.preventDefault(); el.search.focus(); }
      if (e.key === 'Escape') {
        if (!el.editor.hidden) { closeEditor(); return; }
        if (!el.modal.hidden) { hideModal(); return; }
        if (!el.exportModal.hidden) { closeExportModal(); return; }
        if (!el.importModal.hidden) { closeImportModal(); return; }
        if (!el.themeModal.hidden) { closeThemeModal(); return; }
        if (el.sidebar.classList.contains('is-open')) { closeSidebar(); return; }
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (!el.editor.hidden) submitFromForm();
        else if (document.activeElement === el.input) el.form.requestSubmit();
      }
    });

    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => { if (!localStorage.getItem(THEME_KEY)) applyTheme(e.matches ? 'dark' : 'light'); });
  }

  /* ============================================================
     15 · INIT
     ============================================================ */
  function init() {
    applyTheme(Storage.loadTheme());
    applyThemeColor(Storage.loadThemeColor());
    store.tasks = Storage.loadTasks();
    store.folders = Storage.loadFolders();
    // Pulizia: se una task referenzia una cartella eliminata, de-assegna
    const folderIds = new Set(store.folders.map(f => f.id));
    store.tasks.forEach((t) => { if (t.folderId && !folderIds.has(t.folderId)) t.folderId = null; });

    store.subscribe(renderList);
    store.subscribe(renderStats);
    store.subscribe(renderFilters);
    store.subscribe(renderSort);
    store.subscribe(renderSidebar);
    // Dopo ogni cambiamento, ripianifica notifiche (se bridge attivo)
    store.subscribe(() => { if (window.tallyBridge) window.tallyBridge.resync(); });
    store.notify();

    bindEvents();
    notificationsBridge();
    refreshNotifBanner();
    // Poll leggero per aggiornare banner permessi (Swift setta __tallyNotifAuthorized)
    setInterval(refreshNotifBanner, 1500);

    if (matchMedia('(min-width: 769px)').matches) el.input.focus();
  }

  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();
})();
