/* media-novel.js — Novel shelf, paged reader, AI translation pipeline,
 * word notes & find-pages modal for WordPaper. */
(function () {
  'use strict';

  const M = window.__WordPaperMedia;
  const S = M.state;
  const { $, $$ } = M;

  let novelVocabRematchBusy = false;
  let novelNotesActiveTab = 'find';
  let lastNovelWordSearchQuery = '';
  let lastNovelWordSearchResult = null;
  let noteComposerState = { editingId: null, pageIndex: 0, quote: '', color: 'amber' };
  let novelAutoTimer = null;
  let lastRemoteNovelSeq = -1;
  let novelPageReqSeq = 0;
  let novelPendingTargetIdx = null;

  async function rematchActiveNovelVocab(lib) {
    if (!S.activeNovel || novelVocabRematchBusy) return false;
    const novelId = S.activeNovel.id;
    const targetLib = lib || M.currentVocabLibrary();
    novelVocabRematchBusy = true;
    try {
      const res = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/match-vocab`, {
        method: 'POST',
        body: { vocabLibrary: targetLib },
      });
      if (!S.activeNovel || S.activeNovel.id !== novelId) return false;
      if (res && res.novel) S.activeNovel = res.novel;
      if (res && res.vocabMatch) S.activeNovelVocab = res.vocabMatch;
      if (S.currentVocabModalData && S.currentVocabModalData.sourceTitle === S.activeNovel.title) {
        S.currentVocabModalData.vocabMatch = S.activeNovelVocab;
      }
      renderNovelShelf();
      renderNovelDeck();
      if (S.activeChannel === 'novel') M.notifyWallpaperUpdate(true, true);
      const modal = $('#media-vocab-modal');
      if (modal && !modal.hidden && S.currentVocabModalData) M.renderVocabModalBody();
      return true;
    } catch {
      return false;
    } finally {
      novelVocabRematchBusy = false;
    }
  }


  function syncNovelFloatBar() {
    const bar = $('#novel-float-bar');
    if (!bar) return;
    const show = S.activeChannel === 'novel' && Boolean(S.activeNovel && S.activeNovelPage);
    bar.hidden = !show;
    if (!show) return;
    const cur = (S.activeNovel.pageIndex || 0) + 1;
    const total = Math.max(1, S.activeNovel.totalPages || 1);
    const inp = $('#inp-nbar-page');
    if (inp && document.activeElement !== inp) {
      inp.max = String(total);
      inp.value = String(cur);
    }
    const tot = $('#nbar-total');
    if (tot) tot.textContent = `/ ${total} 页`;
    const prev = $('#btn-nbar-prev'); if (prev) prev.disabled = cur <= 1;
    const next = $('#btn-nbar-next'); if (next) next.disabled = cur >= total;
  }

  async function jumpNovelPage(oneBasedPage) {
    if (!S.activeNovel) return;
    const novelId = S.activeNovel.id;
    const total = Math.max(1, S.activeNovel.totalPages || 1);
    const targetIdx = Math.max(0, Math.min(total - 1, Math.round(Number(oneBasedPage) || 1) - 1));
    const currentIdx = novelPendingTargetIdx != null ? novelPendingTargetIdx : (S.activeNovel.pageIndex || 0);
    if (targetIdx === currentIdx) { syncNovelFloatBar(); return; }
    novelPendingTargetIdx = targetIdx;
    const reqToken = ++novelPageReqSeq;
    try {
      const data = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`, {
        method: 'PATCH',
        body: { pageIndex: targetIdx },
      });
      if (reqToken !== novelPageReqSeq || !S.activeNovel || S.activeNovel.id !== novelId) return;
      novelPendingTargetIdx = null;
      S.activeNovel = data.novel;
      S.activeNovelPage = data.page;
      syncActiveNovelNotesFromResponse(data);
      renderNovelShelf();
      renderNovelDeck();
      M.notifyWallpaperUpdate(false, true);
      pushNovelToPatrick(false);
      M.toast(`已跳到第 ${targetIdx + 1} / ${total} 页`);
    } catch (err) {
      if (reqToken === novelPageReqSeq) novelPendingTargetIdx = null;
      M.toast((err && err.message) || '跳转页码失败，请重试');
    }
  }

  function resetNovelAutoTimer() {
    clearInterval(novelAutoTimer);
    novelAutoTimer = null;
    const chk = $('#chk-nbar-auto');
    if (!chk || !chk.checked) return;
    const mins = Math.max(1, Number($('#sel-nbar-min')?.value) || 3);
    novelAutoTimer = setInterval(() => {
      if (S.activeChannel === 'novel' && S.activeNovel) turnNovelPage(1);
    }, mins * 60000);
  }


  /* ---------------- NOVELS ---------------- */
  async function seedRemoteNovelSeq() {
    if (lastRemoteNovelSeq >= 0) return;
    try {
      const r = await fetch('pet-novel-page.json', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json().catch(() => null);
        const seq = Number(d && d.seq) || 0;
        if (lastRemoteNovelSeq < 0) lastRemoteNovelSeq = seq;
      } else if (lastRemoteNovelSeq < 0) {
        lastRemoteNovelSeq = 0;
      }
    } catch {
      if (lastRemoteNovelSeq < 0) lastRemoteNovelSeq = 0;
    }
  }

  async function handleRemoteNovelEvent(d) {
    if (!d || typeof d !== 'object') return;
    if (d.action === 'translate') {
      if (S.activeNovel) translateNovelPages(1);
      return;
    }
    const hasAuthoritativePage = d.pageIndex !== undefined && d.pageIndex !== null && d.pageIndex !== '' && Number.isInteger(Number(d.pageIndex));
    if (hasAuthoritativePage) {
      const targetPage = Number(d.pageIndex);
      if (!S.activeNovel) return;
      if (d.novelId && d.novelId !== S.activeNovel.id) return;
      const loadedPageIdx = S.activeNovelPage
        ? (S.activeNovelPage.index !== undefined ? Number(S.activeNovelPage.index) : Number(S.activeNovelPage.pageIndex))
        : NaN;
      if (S.activeNovel.pageIndex === targetPage && loadedPageIdx === targetPage) {
        return;
      }
      const novelId = S.activeNovel.id;
      novelPendingTargetIdx = null;
      const reqToken = ++novelPageReqSeq;
      try {
        const data = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`);
        if (reqToken !== novelPageReqSeq || !S.activeNovel || S.activeNovel.id !== novelId) return;
        S.activeNovel = data.novel;
        S.activeNovelPage = data.page;
        if (data.vocabMatch) S.activeNovelVocab = data.vocabMatch;
        syncActiveNovelNotesFromResponse(data);
        renderNovelShelf();
        renderNovelDeck();
        M.notifyWallpaperUpdate(false, true);
        if (S.activeNovel && S.activeNovel.displayMode !== 'original' && !S.novelPretranslateRunning) {
          prefetchNextNovelPages(S.activeNovel.id, S.activeNovel.pageIndex + 1, S.activeNovel.targetLang || 'en');
        }
      } catch (err) {
        M.toast((err && err.message) || '同步小说页码失败');
      }
      return;
    }
    if (d.dir) {
      turnNovelPage(Number(d.dir) < 0 ? -1 : 1);
    }
  }

  async function loadNovels() {
    seedRemoteNovelSeq();
    try {
      const data = await M.apiJson('/api/media/novels');
      S.novelList = data.novels || [];
      renderNovelShelf();
      if (!S.activeNovel && S.novelList.length) {
        await selectNovel(S.novelList[0].id, false);
      } else if (S.activeNovel) {
        M.notifyWallpaperUpdate(false);
      }
    } catch (err) {
      M.toast(err.message || '无法加载小说书架');
    }
  }

  function renderNovelShelf() {
    const box = $('#novel-shelf');
    if (!box) return;
    box.innerHTML = '';
    if (!S.novelList.length) {
      box.innerHTML = '<div class="muted">还没有小说，点击上方「Apple 图书」或「TXT / EPUB」导入～</div>';
      const deck = $('#novel-reader-controls');
      if (deck) deck.hidden = true;
      return;
    }
    S.novelList.forEach(item => {
      const row = document.createElement('div');
      row.className = 'media-item' + (S.activeNovel && S.activeNovel.id === item.id ? ' on' : '');
      const body = document.createElement('div');
      body.className = 'media-item-body';
      body.innerHTML = `
        <span class="media-item-title">${M.escapeHtml(item.title)}</span>
        <span class="media-item-meta">${item.progressPct}% · 第 ${item.pageIndex + 1}/${item.totalPages} 页 · 命中 ${item.vocabSummary?.uniqueCount || 0} 词</span>
      `;
      row.addEventListener('click', () => selectNovel(item.id, true));
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'rem-del'; del.textContent = '×'; del.title = '移除';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await M.apiJson(`/api/media/novels/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        if (S.activeNovel && S.activeNovel.id === item.id) { S.activeNovel = null; S.activeNovelPage = null; S.activeNovelVocab = null; S.activeNovelNotes = []; S.activeNovelPageNotes = []; }
        await loadNovels();
        M.toast(`已移除《${item.title}》`);
      });
      row.append(body, del);
      box.appendChild(row);
    });
  }

  function syncActiveNovelNotesFromResponse(data) {
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.notes)) {
      S.activeNovelNotes = data.notes.slice();
    }
    if (Array.isArray(data.pageNotes)) {
      S.activeNovelPageNotes = data.pageNotes.slice();
    } else if (S.activeNovel) {
      const curPage = Number(S.activeNovel.pageIndex) || 0;
      S.activeNovelPageNotes = S.activeNovelNotes.filter(n => n && Number(n.pageIndex) === curPage);
    }
  }

  function buildPageNoteWordMap(pageNotes) {
    const map = Object.create(null);
    const list = Array.isArray(pageNotes) ? pageNotes : [];
    const vocabMatches = (S.activeNovelVocab && Array.isArray(S.activeNovelVocab.matches)) ? S.activeNovelVocab.matches : [];
    for (const n of list) {
      if (!n) continue;
      const key = String(n.wordKey || n.word || '').trim().toLowerCase();
      if (!key) continue;
      if (!map[key]) map[key] = n;
      // Also highlight inflected forms if the noted word appears in vocabMatch
      const matched = vocabMatches.find(m => m && (String(m.word || '').toLowerCase() === key || (Array.isArray(m.forms) && m.forms.some(f => String(f || '').toLowerCase() === key))));
      if (matched) {
        const base = String(matched.word || '').toLowerCase();
        if (base && !map[base]) map[base] = n;
        for (const f of (matched.forms || [])) {
          const fl = String(f || '').toLowerCase();
          if (fl && !map[fl]) map[fl] = n;
        }
      }
    }
    return map;
  }

  function renderNovelPageNotes() {
    const strip = $('#novel-page-notes');
    const notesBtn = $('#btn-novel-notes');
    const totalCount = S.activeNovelNotes.length || (S.activeNovel && Number(S.activeNovel.notesCount)) || 0;
    if (notesBtn) {
      notesBtn.innerHTML = `<img class="wp-ic" src="assets/icons/feat-notes.png" alt="" aria-hidden="true"><span>查词笔记 ${totalCount}</span>`;
      notesBtn.title = `按词查找全书页码，或管理 ${totalCount} 条阅读标注（快捷键 N）`;
    }
    if (!strip) return;
    if (!S.activeNovel || !S.activeNovelPageNotes.length) {
      strip.hidden = true;
      strip.innerHTML = '';
      return;
    }
    strip.hidden = false;
    strip.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'npn-head';
    head.innerHTML = `<span class="memory-sec-h"><img class="wp-ic" src="assets/icons/feat-notes.png" alt="" aria-hidden="true">本页标注（${S.activeNovelPageNotes.length}）</span>`;
    const addMore = document.createElement('button');
    addMore.type = 'button';
    addMore.className = 'npn-mini-btn';
    addMore.textContent = '+ 标注本页';
    addMore.addEventListener('click', () => {
      openNovelNotesModal({
        tab: 'notes',
        compose: { pageIndex: S.activeNovel.pageIndex || 0, word: '', quote: ((S.activeNovelPage && S.activeNovelPage.paragraphs && S.activeNovelPage.paragraphs[0]) || '').slice(0, 180), note: '', color: 'amber' },
      });
    });
    head.appendChild(addMore);
    strip.appendChild(head);

    S.activeNovelPageNotes.forEach((n) => {
      const item = document.createElement('div');
      item.className = 'npn-item';
      const dot = document.createElement('span');
      dot.className = 'nnc-dot c-' + (['amber', 'blue', 'green', 'pink'].includes(n.color) ? n.color : 'amber');
      dot.style.marginTop = '5px';
      const main = document.createElement('div');
      main.className = 'npn-item-main';
      if (n.word) {
        const pill = document.createElement('span');
        pill.className = 'npn-word-pill';
        pill.textContent = n.word;
        main.appendChild(pill);
      }
      main.appendChild(document.createTextNode(n.note || '（已标注）'));
      const acts = document.createElement('div');
      acts.className = 'npn-item-actions';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'npn-mini-btn';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', () => {
        openNovelNotesModal({
          tab: 'notes',
          compose: { editingId: n.id, pageIndex: n.pageIndex, word: n.word || '', quote: n.quote || '', note: n.note || '', color: n.color || 'amber' },
        });
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'npn-mini-btn';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => deleteNovelNoteById(n.id));
      acts.append(editBtn, delBtn);
      item.append(dot, main, acts);
      strip.appendChild(item);
    });
  }

  async function selectNovel(id, pushDesktop) {
    try {
      const data = await M.apiJson(`/api/media/novels/${encodeURIComponent(id)}`);
      S.activeNovel = data.novel;
      S.activeNovelPage = data.page;
      S.activeNovelVocab = data.vocabMatch;
      S.activeNovelNotes = Array.isArray(data.notes) ? data.notes.slice() : [];
      S.activeNovelPageNotes = Array.isArray(data.pageNotes)
        ? data.pageNotes.slice()
        : S.activeNovelNotes.filter(n => n && Number(n.pageIndex) === (S.activeNovel.pageIndex || 0));
      renderNovelShelf();
      renderNovelDeck();
      M.notifyWallpaperUpdate(Boolean(pushDesktop));
      if (M.needsBasicWordAnnotation(S.activeNovelVocab)) {
        rematchActiveNovelVocab(M.currentVocabLibrary());
      }
    } catch (err) {
      M.toast(err.message || '打开小说失败');
    }
  }

  function renderNovelDeck() {
    const deck = $('#novel-reader-controls');
    if (!deck) return;
    if (!S.activeNovel || !S.activeNovelPage) { deck.hidden = true; syncNovelFloatBar(); return; }
    deck.hidden = false;
    syncNovelFloatBar();
    $('#novel-active-title').textContent = S.activeNovel.title;
    $('#novel-page-label').textContent = `${(S.activeNovel.pageIndex || 0) + 1} / ${S.activeNovel.totalPages || 1}`;
    const prefs = M.getPodcastPrefs();
    const filteredVocab = M.getFilteredNovelVocab(prefs);
    S.lastNovelVocabFilterSig = M.computeNovelVocabFilterSig(prefs, filteredVocab);
    M.updateNovelVocabHitsButton(filteredVocab);
    renderNovelPageNotes();
    $('#sel-novel-mode').value = S.activeNovel.displayMode || 'original';
    $('#sel-novel-lang').value = S.activeNovel.targetLang || 'en';
    M.syncPodcastPrefsUI();
    $('#btn-novel-prev').disabled = (S.activeNovel.pageIndex || 0) <= 0;
    $('#btn-novel-next').disabled = (S.activeNovel.pageIndex || 0) >= (S.activeNovel.totalPages || 1) - 1;

    const textBox = $('#novel-live-text');
    textBox.innerHTML = '';
    const hitSet = M.buildHitSet(filteredVocab);
    const noteMap = buildPageNoteWordMap(S.activeNovelPageNotes);
    const mode = S.activeNovel.displayMode || 'original';
    const order = prefs.bilingualOrder;
    const trans = (S.activeNovelPage.translations && S.activeNovelPage.translations[S.activeNovel.targetLang || 'en']) || [];
    (S.activeNovelPage.paragraphs || []).forEach((para, idx) => {
      const tPara = trans[idx] || '';
      let primary = para;
      let secondary = '';
      if (mode === 'target') {
        primary = tPara || para;
      } else if (mode === 'bilingual' && tPara) {
        if (order === 'target-top') { primary = tPara; secondary = para; }
        else { primary = para; secondary = tPara; }
      }
      const block = document.createElement('div');
      block.appendChild(M.renderInteractiveParagraph(primary, hitSet, primary, noteMap));
      if (secondary) {
        const sub = M.renderInteractiveParagraph(secondary, hitSet, secondary, noteMap);
        sub.className = 'media-para-sub';
        block.appendChild(sub);
      }
      textBox.appendChild(block);
    });
  }

  /* ---------------- Novel Word-to-Page Search & Notes Modal (v2.7.9) ---------------- */
  const NOTE_COLOR_LABELS = { amber: '重点', blue: '词汇', green: '句型', pink: '易错' };

  function escapeRegExp(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlightSnippetHtml(snippet, matchedText, fallbackQuery) {
    const raw = String(snippet || '');
    const target = String(matchedText || fallbackQuery || '').trim();
    if (!raw || !target) return M.escapeHtml(raw);
    const rx = new RegExp(escapeRegExp(target), 'ig');
    let out = '';
    let last = 0;
    let m;
    while ((m = rx.exec(raw)) !== null) {
      if (m.index > last) out += M.escapeHtml(raw.slice(last, m.index));
      out += `<mark>${M.escapeHtml(m[0])}</mark>`;
      last = m.index + m[0].length;
      if (!m[0].length) rx.lastIndex++;
    }
    if (last < raw.length) out += M.escapeHtml(raw.slice(last));
    return out;
  }

  function updateNovelNotesModalHeader() {
    const sub = $('#novel-notes-subtitle');
    if (sub && S.activeNovel) {
      sub.textContent = `《${S.activeNovel.title}》· 共 ${S.activeNovel.totalPages || 1} 页 · 已有 ${S.activeNovelNotes.length} 条标注`;
    }
  }

  function switchNovelNotesTab(tab) {
    novelNotesActiveTab = tab === 'notes' ? 'notes' : 'find';
    const findTab = $('#tab-novel-find-word');
    const allTab = $('#tab-novel-all-notes');
    const findPanel = $('#panel-novel-find-word');
    const allPanel = $('#panel-novel-all-notes');
    if (findTab) {
      findTab.classList.toggle('on', novelNotesActiveTab === 'find');
      findTab.setAttribute('aria-selected', String(novelNotesActiveTab === 'find'));
    }
    if (allTab) {
      allTab.classList.toggle('on', novelNotesActiveTab === 'notes');
      allTab.setAttribute('aria-selected', String(novelNotesActiveTab === 'notes'));
    }
    if (findPanel) findPanel.hidden = novelNotesActiveTab !== 'find';
    if (allPanel) allPanel.hidden = novelNotesActiveTab !== 'notes';
    if (novelNotesActiveTab === 'notes') renderNovelNotesList();
  }

  function renderNovelQuickWords() {
    const box = $('#novel-quick-words');
    if (!box) return;
    box.innerHTML = '';
    if (!S.activeNovel) return;
    const filtered = M.getFilteredNovelVocab(M.getPodcastPrefs());
    const matches = filtered.matches || [];
    if (!matches.length) return;
    const pageText = [
      ...((S.activeNovelPage && S.activeNovelPage.paragraphs) || []),
      ...((S.activeNovelPage && S.activeNovelPage.translations && S.activeNovelPage.translations[S.activeNovel.targetLang || 'en']) || []),
    ].join(' ').toLowerCase();
    const onPage = [];
    const others = [];
    for (const m of matches) {
      if (!m || !m.word) continue;
      const terms = [m.word, ...(m.forms || [])].filter(Boolean).map(s => String(s).toLowerCase());
      const hitPage = pageText && terms.some(t => pageText.includes(t));
      if (hitPage) onPage.push(m);
      else others.push(m);
    }
    const picked = [...onPage.slice(0, 8), ...others.slice(0, Math.max(0, 14 - Math.min(8, onPage.length)))];
    picked.forEach((m, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'novel-quick-chip' + (i < Math.min(8, onPage.length) ? ' on-page' : '');
      btn.textContent = m.word;
      btn.title = `点击查找「${m.word}」在全书出现的页面`;
      btn.addEventListener('click', () => {
        const inp = $('#inp-novel-word-search');
        if (inp) inp.value = m.word;
        searchNovelWordPages(m.word);
      });
      box.appendChild(btn);
    });
  }

  function setNoteComposerColor(color) {
    const c = ['amber', 'blue', 'green', 'pink'].includes(color) ? color : 'amber';
    noteComposerState.color = c;
    $$('#novel-note-composer .nnc-color-btn').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.noteColor === c);
    });
  }

  function openNoteComposer({ editingId = null, pageIndex = null, word = '', quote = '', note = '', color = 'amber' } = {}) {
    const box = $('#novel-note-composer');
    if (!box || !S.activeNovel) return;
    const targetPage = Number.isInteger(Number(pageIndex)) ? Number(pageIndex) : (S.activeNovel.pageIndex || 0);
    noteComposerState = {
      editingId: editingId || null,
      pageIndex: targetPage,
      quote: String(quote || '').trim(),
      color: ['amber', 'blue', 'green', 'pink'].includes(color) ? color : 'amber',
    };
    const titleEl = $('#novel-note-composer-title');
    if (titleEl) titleEl.textContent = `${noteComposerState.editingId ? '编辑标注' : '新建标注'} · 第 ${targetPage + 1} 页`;
    const wordInp = $('#inp-note-word');
    if (wordInp) wordInp.value = String(word || '');
    const bodyInp = $('#inp-note-body');
    if (bodyInp) bodyInp.value = String(note || '');
    const quoteEl = $('#novel-note-quote');
    if (quoteEl) {
      if (noteComposerState.quote) {
        quoteEl.textContent = `“${noteComposerState.quote}”`;
        quoteEl.hidden = false;
      } else {
        quoteEl.textContent = '';
        quoteEl.hidden = true;
      }
    }
    setNoteComposerColor(noteComposerState.color);
    box.hidden = false;
    setTimeout(() => { (bodyInp || wordInp)?.focus(); }, 20);
  }

  function closeNoteComposer() {
    const box = $('#novel-note-composer');
    if (box) box.hidden = true;
    noteComposerState.editingId = null;
  }

  async function saveNovelNoteFromComposer() {
    if (!S.activeNovel) return;
    const word = String($('#inp-note-word')?.value || '').trim();
    const note = String($('#inp-note-body')?.value || '').trim();
    if (!word && !note) {
      M.toast('请至少填写关联词汇或标注内容');
      return;
    }
    const saveBtn = $('#btn-novel-note-save');
    if (saveBtn) saveBtn.disabled = true;
    const novelId = S.activeNovel.id;
    try {
      let res;
      if (noteComposerState.editingId) {
        res = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/notes/${encodeURIComponent(noteComposerState.editingId)}`, {
          method: 'PATCH',
          body: { word, note, quote: noteComposerState.quote, color: noteComposerState.color },
        });
      } else {
        res = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/notes`, {
          method: 'POST',
          body: { word, pageIndex: noteComposerState.pageIndex, note, quote: noteComposerState.quote, color: noteComposerState.color },
        });
      }
      if (!S.activeNovel || S.activeNovel.id !== novelId) return;
      if (res && res.novel) S.activeNovel = res.novel;
      syncActiveNovelNotesFromResponse(res);
      closeNoteComposer();
      updateNovelNotesModalHeader();
      renderNovelDeck();
      renderNovelNotesList();
      if (lastNovelWordSearchQuery && novelNotesActiveTab === 'find') {
        searchNovelWordPages(lastNovelWordSearchQuery, { silentEmpty: true });
      }
      M.notifyWallpaperUpdate(true, true);
      M.toast('✓ 标注已保存');
    } catch (err) {
      M.toast((err && err.message) || '保存标注失败');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  async function deleteNovelNoteById(noteId) {
    if (!S.activeNovel || !noteId) return;
    const novelId = S.activeNovel.id;
    try {
      const res = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/notes/${encodeURIComponent(noteId)}`, {
        method: 'DELETE',
      });
      if (!S.activeNovel || S.activeNovel.id !== novelId) return;
      if (res && res.novel) S.activeNovel = res.novel;
      syncActiveNovelNotesFromResponse(res);
      updateNovelNotesModalHeader();
      renderNovelDeck();
      renderNovelNotesList();
      if (lastNovelWordSearchQuery && !$('#novel-notes-modal')?.hidden && novelNotesActiveTab === 'find') {
        searchNovelWordPages(lastNovelWordSearchQuery, { silentEmpty: true });
      }
      M.notifyWallpaperUpdate(true, true);
      M.toast('已删除标注');
    } catch (err) {
      M.toast((err && err.message) || '删除标注失败');
    }
  }

  function renderNovelWordMatches(res, query) {
    const metaEl = $('#novel-word-search-meta');
    const listEl = $('#novel-word-matches');
    if (!listEl) return;
    listEl.innerHTML = '';
    const matches = (res && Array.isArray(res.matches)) ? res.matches : [];
    const totalPages = Number(res && res.totalPagesMatched) || 0;
    const totalOcc = Number(res && res.totalOccurrences) || 0;
    if (metaEl) {
      if (!totalPages) {
        metaEl.textContent = `未在《${S.activeNovel ? S.activeNovel.title : ''}》中找到「${query}」`;
      } else {
        const extra = matches.length < totalPages ? `（展示前 ${matches.length} 页）` : '';
        metaEl.textContent = `全书共 ${totalPages} 页命中「${query}」，累计 ${totalOcc} 处${extra}`;
      }
    }
    if (!matches.length) {
      listEl.innerHTML = '<div class="muted" style="padding:12px 4px">试试英文原形、中文释义关键词，或点击上方词书快捷词。</div>';
      return;
    }
    matches.forEach((m) => {
      const card = document.createElement('div');
      card.className = 'novel-match-card';
      const head = document.createElement('div');
      head.className = 'nmc-head';
      const meta = document.createElement('div');
      meta.className = 'nmc-meta';
      const noteCnt = Number(m.wordNoteCount || m.noteCount || m.pageNoteCount) || 0;
      meta.innerHTML = `<span class="nmc-page">第 ${Number(m.pageIndex) + 1} 页</span>`
        + (m.chapterTitle ? `<span>${M.escapeHtml(m.chapterTitle)}</span>` : '')
        + (m.source === 'translation' ? '<span class="nmc-badge">译文</span>' : '')
        + `<span>${Number(m.occurrencesOnPage) || 1} 处</span>`
        + (noteCnt > 0 ? `<span class="nmc-badge"><img class="wp-ic" src="assets/icons/feat-notes.png" alt="" aria-hidden="true">${noteCnt} 条标注</span>` : '');

      const acts = document.createElement('div');
      acts.className = 'nmc-actions';
      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'btn small primary';
      jumpBtn.textContent = '直达该页 ↗';
      jumpBtn.addEventListener('click', async () => {
        closeNovelNotesModal();
        await jumpNovelPage(Number(m.pageIndex) + 1);
      });
      const noteBtn = document.createElement('button');
      noteBtn.type = 'button';
      noteBtn.className = 'btn small soft';
      noteBtn.innerHTML = '<img class="wp-ic" src="assets/icons/feat-notes.png" alt="" aria-hidden="true"><span>标注笔记</span>';
      noteBtn.addEventListener('click', () => {
        openNoteComposer({
          pageIndex: Number(m.pageIndex),
          word: query,
          quote: m.snippet || '',
          note: '',
          color: 'amber',
        });
      });
      acts.append(noteBtn, jumpBtn);
      head.append(meta, acts);

      const snip = document.createElement('div');
      snip.className = 'nmc-snippet';
      snip.innerHTML = highlightSnippetHtml(m.snippet || '', m.matchedText || '', query);

      card.append(head, snip);
      listEl.appendChild(card);
    });
  }

  async function searchNovelWordPages(rawQuery, { silentEmpty = false } = {}) {
    if (!S.activeNovel) return;
    const query = String(rawQuery || '').trim();
    const metaEl = $('#novel-word-search-meta');
    const listEl = $('#novel-word-matches');
    if (!query) {
      if (!silentEmpty && metaEl) metaEl.textContent = '请输入要查找的英文或中文词汇';
      if (listEl) listEl.innerHTML = '';
      return;
    }
    lastNovelWordSearchQuery = query;
    const novelId = S.activeNovel.id;
    if (metaEl) metaEl.textContent = `正在全书检索「${query}」…`;
    try {
      const res = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/find-word?q=${encodeURIComponent(query)}&limit=80`);
      if (!S.activeNovel || S.activeNovel.id !== novelId || lastNovelWordSearchQuery !== query) return;
      lastNovelWordSearchResult = res;
      renderNovelWordMatches(res, query);
    } catch (err) {
      if (metaEl) metaEl.textContent = `检索失败：${(err && err.message) || '请稍后重试'}`;
    }
  }

  function renderNovelNotesList() {
    const listEl = $('#novel-notes-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    const filterQ = String($('#inp-notes-filter')?.value || '').trim().toLowerCase();
    const notes = S.activeNovelNotes.filter((n) => {
      if (!n) return false;
      if (!filterQ) return true;
      return [n.word, n.note, n.quote, n.chapterTitle]
        .filter(Boolean).join(' ').toLowerCase().includes(filterQ);
    });
    if (!notes.length) {
      listEl.innerHTML = `<div class="muted" style="padding:14px 4px">${S.activeNovelNotes.length ? '没有匹配筛选条件的笔记。' : '还没有阅读标注。点击「+ 标注本页」或在正文点词查词后即可添加！'}</div>`;
      return;
    }
    notes.forEach((n) => {
      const card = document.createElement('div');
      const color = ['amber', 'blue', 'green', 'pink'].includes(n.color) ? n.color : 'amber';
      card.className = 'novel-note-card';
      card.dataset.noteColor = color;
      const head = document.createElement('div');
      head.className = 'nmc-head';
      const meta = document.createElement('div');
      meta.className = 'nmc-meta';
      const dot = document.createElement('span');
      dot.className = 'nnc-dot c-' + color;
      meta.appendChild(dot);
      if (n.word) {
        const pill = document.createElement('span');
        pill.className = 'npn-word-pill';
        pill.textContent = n.word;
        meta.appendChild(pill);
      }
      const tag = document.createElement('span');
      tag.textContent = NOTE_COLOR_LABELS[color] || '重点';
      meta.appendChild(tag);
      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'npn-mini-btn';
      jumpBtn.textContent = `第 ${Number(n.pageIndex) + 1} 页 ↗`;
      jumpBtn.addEventListener('click', async () => {
        closeNovelNotesModal();
        await jumpNovelPage(Number(n.pageIndex) + 1);
      });
      meta.appendChild(jumpBtn);

      const acts = document.createElement('div');
      acts.className = 'nmc-actions';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn small ghost';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', () => {
        openNoteComposer({
          editingId: n.id,
          pageIndex: n.pageIndex,
          word: n.word || '',
          quote: n.quote || '',
          note: n.note || '',
          color,
        });
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn small ghost';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => deleteNovelNoteById(n.id));
      acts.append(editBtn, delBtn);
      head.append(meta, acts);
      card.appendChild(head);

      if (n.quote) {
        const quoteEl = document.createElement('div');
        quoteEl.className = 'nnc-quote';
        quoteEl.textContent = `“${n.quote}”`;
        card.appendChild(quoteEl);
      }
      if (n.note) {
        const bodyEl = document.createElement('div');
        bodyEl.className = 'nnc-note-body';
        bodyEl.textContent = n.note;
        card.appendChild(bodyEl);
      }
      listEl.appendChild(card);
    });
  }

  function exportNovelNotesMarkdown() {
    if (!S.activeNovel) return;
    if (!S.activeNovelNotes.length) {
      M.toast('当前小说还没有可导出的笔记');
      return;
    }
    const lines = [`# 《${S.activeNovel.title}》阅读标注与查词笔记`, ''];
    for (const n of S.activeNovelNotes) {
      const colorName = NOTE_COLOR_LABELS[n.color] || '重点';
      const header = `## 第 ${Number(n.pageIndex) + 1} 页${n.chapterTitle ? ` · ${n.chapterTitle}` : ''}${n.word ? ` · ${n.word}` : ''} [${colorName}]`;
      lines.push(header);
      if (n.quote) lines.push(`> ${String(n.quote).replace(/\n+/g, ' ')}`);
      if (n.note) lines.push('', n.note);
      lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle = String(S.activeNovel.title || 'novel').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 48);
    a.download = `wordpaper-${safeTitle}-notes.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    M.toast(`已导出 ${S.activeNovelNotes.length} 条 Markdown 笔记 ✓`);
  }

  function closeNovelNotesModal() {
    const modal = $('#novel-notes-modal');
    if (modal) modal.hidden = true;
    closeNoteComposer();
  }

  async function openNovelNotesModal({ tab = 'find', query = '', compose = null } = {}) {
    if (!S.activeNovel) {
      M.toast('请先选择一本小说');
      return;
    }
    const modal = $('#novel-notes-modal');
    if (!modal) return;
    const novelId = S.activeNovel.id;
    updateNovelNotesModalHeader();
    renderNovelQuickWords();
    switchNovelNotesTab(tab);
    if (compose) {
      openNoteComposer(compose);
    } else {
      closeNoteComposer();
    }
    modal.hidden = false;
    // Refresh latest notes from server in background
    M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/notes`).then((res) => {
      if (!S.activeNovel || S.activeNovel.id !== novelId || !res || !Array.isArray(res.notes)) return;
      syncActiveNovelNotesFromResponse(res);
      updateNovelNotesModalHeader();
      renderNovelPageNotes();
      if (novelNotesActiveTab === 'notes') renderNovelNotesList();
    }).catch(() => {});

    const searchInp = $('#inp-novel-word-search');
    if (query) {
      if (searchInp) searchInp.value = String(query);
      searchNovelWordPages(query);
    } else if (!compose && novelNotesActiveTab === 'find') {
      if (searchInp) setTimeout(() => searchInp.focus(), 20);
      if (lastNovelWordSearchQuery && lastNovelWordSearchResult) {
        renderNovelWordMatches(lastNovelWordSearchResult, lastNovelWordSearchQuery);
      }
    }
  }

  async function turnNovelPage(delta) {
    if (!S.activeNovel) return;
    const novelId = S.activeNovel.id;
    const baseIdx = novelPendingTargetIdx != null ? novelPendingTargetIdx : (S.activeNovel.pageIndex || 0);
    const nextIdx = Math.max(0, Math.min((S.activeNovel.totalPages || 1) - 1, baseIdx + delta));
    if (nextIdx === baseIdx) return;
    novelPendingTargetIdx = nextIdx;
    const reqToken = ++novelPageReqSeq;
    try {
      const data = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`, {
        method: 'PATCH',
        body: { pageIndex: nextIdx },
      });
      if (reqToken !== novelPageReqSeq || !S.activeNovel || S.activeNovel.id !== novelId) return;
      novelPendingTargetIdx = null;
      S.activeNovel = data.novel;
      S.activeNovelPage = data.page;
      syncActiveNovelNotesFromResponse(data);
      renderNovelShelf();
      renderNovelDeck();
      M.notifyWallpaperUpdate(false, true);
      pushNovelToPatrick(false);
      // 智能后台预翻：双语或目标语阅读时，自动提前翻译接下来的 2 页，翻页零等待
      if (S.activeNovel && S.activeNovel.displayMode !== 'original' && !S.novelPretranslateRunning) {
        prefetchNextNovelPages(S.activeNovel.id, S.activeNovel.pageIndex + 1, S.activeNovel.targetLang || 'en');
      }
    } catch (err) {
      if (reqToken === novelPageReqSeq) novelPendingTargetIdx = null;
      M.toast((err && err.message) || '翻页失败，请重试');
    }
  }

  async function prefetchNextNovelPages(novelId, startPage, targetLang) {
    try {
      await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/translate`, {
        method: 'POST',
        body: { targetLang, pageIndex: startPage, count: 2 },
      });
    } catch {}
  }

  async function runOneClickNovelPretranslate() {
    if (!S.activeNovel) return;
    const btn = $('#btn-novel-translate-batch');
    const prog = $('#novel-translate-progress');
    if (S.novelPretranslateRunning) {
      S.novelPretranslateStop = true;
      M.setButtonLabel(btn, '正在暂停…');
      return;
    }
    S.novelPretranslateRunning = true;
    S.novelPretranslateStop = false;
    const novelId = S.activeNovel.id;
    const targetLang = $('#sel-novel-lang').value || 'en';
    const total = Math.max(1, S.activeNovel.totalPages || 1);
    const startFrom = S.activeNovel.pageIndex || 0;
    const maxPagesToPre = Math.min(total - startFrom, 30);
    M.setButtonLabel(btn, '暂停预翻译');
    let modelLabel = S.aiModelCache.label || 'AI 模型';
    let done = 0;
    let curBatchLabel = `第 ${startFrom + 1}–${Math.min(startFrom + 3, startFrom + maxPagesToPre)} 页`;
    const tracker = M.createTranslateTracker(prog, {
      kind: 'novel-batch',
      initialText: `正在调用 AI（${modelLabel}）预翻译 ${curBatchLabel}（0/${maxPagesToPre}）…`,
      onRetry: () => runOneClickNovelPretranslate(),
    });
    M.getActiveAiModelLabel().then((lbl) => {
      if (lbl && lbl !== modelLabel) {
        modelLabel = lbl;
        tracker.update(`正在调用 AI（${modelLabel}）预翻译 ${curBatchLabel}（${done}/${maxPagesToPre}）…`, { syncDesktop: true });
      }
    });

    try {
      for (let offset = 0; offset < maxPagesToPre; offset += 3) {
        if (S.novelPretranslateStop || !S.activeNovel || S.activeNovel.id !== novelId) break;
        const batch = Math.min(3, maxPagesToPre - offset);
        const batchStart = startFrom + offset + 1;
        const batchEnd = batchStart + batch - 1;
        curBatchLabel = batch > 1 ? `第 ${batchStart}–${batchEnd} 页` : `第 ${batchStart} 页`;
        tracker.update(`正在调用 AI（${modelLabel}）预翻译 ${curBatchLabel}（${done}/${maxPagesToPre}）…`, { syncDesktop: true });
        const data = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/translate`, {
          method: 'POST',
          body: { targetLang, pageIndex: startFrom + offset, count: batch },
        });
        if (data && data.model) {
          M.updateCachedAiModelLabel(data.model);
          modelLabel = data.model;
        }
        done += batch;
        S.activeNovel = data.novel;
        S.activeNovelPage = data.page;
        S.activeNovelVocab = data.vocabMatch;
        syncActiveNovelNotesFromResponse(data);
        if (offset === 0 && S.activeNovel.displayMode === 'original') {
          const patched = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`, {
            method: 'PATCH',
            body: { displayMode: 'bilingual', targetLang },
          });
          S.activeNovel = patched.novel;
          S.activeNovelPage = patched.page;
        }
        tracker.update(`AI（${modelLabel}）预翻译进度：${done}/${maxPagesToPre} 页（已缓存）…`);
        renderNovelShelf();
        renderNovelDeck();
        if (offset === 0) M.notifyWallpaperUpdate(true, true);
      }
      const doneMsg = S.novelPretranslateStop
        ? `已暂停预翻译（已缓存 ${done} 页）`
        : `✓ 已由 ${modelLabel} 完成 ${done} 页 AI 预翻译并缓存`;
      tracker.succeed(doneMsg, 3500);
      M.toast(doneMsg);
    } catch (err) {
      const msg = (err && err.message) || '预翻译中断';
      tracker.fail(`预翻译失败（已完成 ${done}/${maxPagesToPre} 页）：${msg}`);
      M.toast(msg);
    } finally {
      S.novelPretranslateRunning = false;
      S.novelPretranslateStop = false;
      M.setButtonLabel(btn, '一键 AI 预翻译');
    }
  }

  function pushNovelToPatrick(speak) {
    if (!S.activeNovel || !S.activeNovelPage) return;
    const lang = S.activeNovel.targetLang || 'en';
    const trans = (S.activeNovelPage.translations && S.activeNovelPage.translations[lang]) || [];
    const order = M.getPodcastPrefs().bilingualOrder;
    const para0 = S.activeNovelPage.paragraphs[0] || '';
    const tr0 = trans[0] || '';
    let primary = para0;
    let secondary = '';
    if (S.activeNovel.displayMode === 'target') {
      primary = tr0 || para0;
    } else if (S.activeNovel.displayMode === 'bilingual') {
      if (order === 'target-top' && tr0) { primary = tr0; secondary = para0; }
      else { primary = para0; secondary = tr0; }
    }
    const hitSet = M.buildHitSet(S.activeNovelVocab);
    const hits = [];
    const tokens = (primary + ' ' + secondary).match(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*/g) || [];
    for (const tok of tokens) {
      const h = hitSet[tok.toLowerCase()];
      if (h && !hits.includes(h.word)) hits.push(h.word);
      if (hits.length >= 4) break;
    }
    M.pushPatrickSubtitle({
      mode: 'novel',
      header: `${S.activeNovel.title} · P.${(S.activeNovel.pageIndex || 0) + 1}`,
      primary,
      secondary,
      highlights: hits,
      speak: Boolean(speak),
      ms: 11000,
    });
  }

  async function translateNovelPages(count) {
    if (!S.activeNovel) return;
    const novelId = S.activeNovel.id;
    const pageIdx = S.activeNovel.pageIndex || 0;
    const pageNum = pageIdx + 1;
    const targetLang = $('#sel-novel-lang')?.value || S.activeNovel.targetLang || 'en';
    const btn = count > 1 ? $('#btn-novel-translate-batch') : $('#btn-novel-translate');
    const oldTxt = M.getButtonLabel(btn);
    if (btn) { btn.disabled = true; M.setButtonLabel(btn, '翻译中…'); }
    let modelLabel = S.aiModelCache.label || 'AI 模型';
    const tracker = M.createTranslateTracker($('#novel-translate-progress'), {
      kind: 'novel',
      initialText: `正在调用 AI（${modelLabel}）翻译第 ${pageNum} 页…`,
      onRetry: () => translateNovelPages(count),
    });
    M.getActiveAiModelLabel().then((lbl) => {
      if (lbl && lbl !== modelLabel) {
        modelLabel = lbl;
        tracker.update(`正在调用 AI（${modelLabel}）翻译第 ${pageNum} 页…`, { syncDesktop: true });
      }
    });
    try {
      const data = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/translate`, {
        method: 'POST',
        body: { targetLang, pageIndex: pageIdx, count },
      });
      if (data && data.model) {
        M.updateCachedAiModelLabel(data.model);
        modelLabel = data.model;
      }
      if (!S.activeNovel || S.activeNovel.id !== novelId) {
        tracker.cancel(true);
        return;
      }
      S.activeNovel = data.novel;
      S.activeNovelPage = data.page;
      S.activeNovelVocab = data.vocabMatch;
      syncActiveNovelNotesFromResponse(data);
      if (S.activeNovel.displayMode === 'original') {
        const patched = await M.apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`, {
          method: 'PATCH',
          body: { displayMode: 'bilingual', targetLang },
        });
        S.activeNovel = patched.novel;
        S.activeNovelPage = patched.page;
      }
      renderNovelShelf();
      renderNovelDeck();
      tracker.succeed(`✓ 已由 ${modelLabel} 完成第 ${pageNum} 页翻译`, 3500);
      M.notifyWallpaperUpdate(true, true);
      pushNovelToPatrick(false);
      M.toast(`✓ 已由 ${modelLabel} 完成第 ${pageNum} 页翻译`);
    } catch (err) {
      const msg = (err && err.message) || '翻译失败';
      tracker.fail(`第 ${pageNum} 页翻译失败：${msg}`);
      M.toast(msg);
    } finally {
      if (btn) { btn.disabled = false; M.setButtonLabel(btn, oldTxt); }
    }
  }


  async function openAppleBooksPicker() {
    const modal = $('#media-picker-modal');
    $('#media-picker-title').textContent = '从 macOS Apple 图书导入';
    $('#media-picker-hint').textContent = '已自动扫描本机 Apple Books 书库中的 EPUB / TXT 电子书（PDF 暂略）。';
    const list = $('#media-picker-list');
    list.innerHTML = '<div class="muted">正在扫描本机 Apple 图书…</div>';
    modal.hidden = false;
    try {
      const data = await M.apiJson('/api/media/novels/apple-books');
      const books = data.books || [];
      list.innerHTML = '';
      if (!books.length) {
        if (data.permissionRequired) {
          M.renderPermissionGuide('books', list, modal);
        } else {
          list.innerHTML = '<div class="muted">未在 Apple Books 中找到 EPUB / TXT 图书，你也可以直接点「TXT / EPUB」导入本地文件。</div>';
        }
        return;
      }
      books.forEach(b => {
        const row = document.createElement('div');
        row.className = 'media-picker-row';
        row.innerHTML = `
          <div class="media-picker-info">
            <strong>${M.escapeHtml(b.title)}</strong>
            <span>${M.escapeHtml(b.author || '未知作者')} · ${b.format.toUpperCase()}</span>
          </div>
        `;
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'btn small primary'; btn.textContent = '导入';
        btn.addEventListener('click', async () => {
          btn.disabled = true; btn.textContent = '导入中…';
          try {
            const res = await M.apiJson('/api/media/novels/import', {
              method: 'POST',
              body: {
                source: 'apple-books',
                filePath: b.path,
                vocabLibrary: M.currentVocabLibrary(),
                targetLang: $('#sel-novel-lang')?.value || 'en',
              },
            });
            modal.hidden = true;
            await loadNovels();
            await selectNovel(res.novel.id, true);
            M.openVocabModal(res.novel.title, res.vocabMatch);
          } catch (err) {
            M.toast(err.message || '导入失败');
            btn.disabled = false; btn.textContent = '导入';
          }
        });
        row.appendChild(btn);
        list.appendChild(row);
      });
    } catch (err) {
      list.innerHTML = `<div class="muted">${M.escapeHtml(err.message || '扫描失败')}</div>`;
    }
  }


  async function importNovelFile(file) {
    M.toast(`正在解析《${file.name}》…`);
    const isEpub = /\.epub$/i.test(file.name);
    const body = {
      source: 'local',
      fileName: file.name,
      vocabLibrary: M.currentVocabLibrary(),
      targetLang: $('#sel-novel-lang')?.value || 'en',
    };
    if (isEpub) body.base64 = await M.readFileAsBase64(file);
    else body.content = await file.text();
    const res = await M.apiJson('/api/media/novels/import', { method: 'POST', body });
    M.setChannel('novel');
    await loadNovels();
    await selectNovel(res.novel.id, true);
    M.openVocabModal(res.novel.title, res.vocabMatch);
  }


  function bindNovelEvents() {
    // Novel controls
    $('#btn-novel-apple-books')?.addEventListener('click', openAppleBooksPicker);
    $('#file-novel-import')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        M.toast(`正在解析《${file.name}》…`);
        const isEpub = /\.epub$/i.test(file.name);
        const body = {
          source: 'local',
          fileName: file.name,
          vocabLibrary: M.currentVocabLibrary(),
          targetLang: $('#sel-novel-lang')?.value || 'en',
        };
        if (isEpub) body.base64 = await M.readFileAsBase64(file);
        else body.content = await file.text();
        const res = await M.apiJson('/api/media/novels/import', { method: 'POST', body });
        await loadNovels();
        await selectNovel(res.novel.id, true);
        M.openVocabModal(res.novel.title, res.vocabMatch);
      } catch (err) {
        M.toast(err.message || '导入小说失败');
      }
    });
    $('#btn-novel-prev')?.addEventListener('click', () => turnNovelPage(-1));
    $('#btn-novel-next')?.addEventListener('click', () => turnNovelPage(1));
    $('#btn-nbar-prev')?.addEventListener('click', () => turnNovelPage(-1));
    $('#btn-nbar-next')?.addEventListener('click', () => turnNovelPage(1));
    $('#inp-nbar-page')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); jumpNovelPage(e.target.value); e.target.blur(); }
    });
    $('#inp-nbar-page')?.addEventListener('change', (e) => jumpNovelPage(e.target.value));
    $('#chk-nbar-auto')?.addEventListener('change', () => {
      resetNovelAutoTimer();
      const mins = Math.max(1, Number($('#sel-nbar-min')?.value) || 3);
      M.toast($('#chk-nbar-auto').checked ? `已开启小说自动翻页（每 ${mins} 分钟翻一页并更新壁纸）` : '已关闭小说自动翻页');
    });
    $('#sel-nbar-min')?.addEventListener('change', resetNovelAutoTimer);

    // Keyboard shortcuts for novel page turning: ← / → / Space / PageUp / PageDown / [ / ] / T / R
    document.addEventListener('keydown', (e) => {
      if (S.activeChannel !== 'novel' || !S.activeNovel) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('dialog[open], .modal-overlay:not([hidden])')) return;
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || document.activeElement?.isContentEditable) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ']' || e.key === ' ') {
        e.preventDefault();
        turnNovelPage(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === '[') {
        e.preventDefault();
        turnNovelPage(-1);
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        translateNovelPages(1);
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        pushNovelToPatrick(true);
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        openNovelNotesModal({ tab: 'find' });
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const modal = $('#novel-notes-modal');
      if (modal && !modal.hidden) closeNovelNotesModal();
    });

    // Click left / right 18% edge of preview canvas to turn novel pages effortlessly
    const previewCanvas = $('#preview-canvas');
    if (previewCanvas) {
      let downX = 0, downY = 0;
      previewCanvas.addEventListener('pointerdown', (e) => { downX = e.clientX; downY = e.clientY; });
      previewCanvas.addEventListener('pointerup', (e) => {
        if (S.activeChannel !== 'novel' || !S.activeNovel) return;
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8) return; // ignore drags
        const rect = previewCanvas.getBoundingClientRect();
        if (!rect.width) return;
        const frac = (e.clientX - rect.left) / rect.width;
        if (frac <= 0.18) turnNovelPage(-1);
        else if (frac >= 0.82) turnNovelPage(1);
      });
    }

    // Fallback poll ONLY when SSE isn't connected (SSE handles < 2ms instant desktop page turns!)
    setInterval(async () => {
      if (S.activeChannel !== 'novel' || !S.activeNovel) return;
      if (S.desktopSse && S.desktopSse.readyState === 1) return;
      try {
        const r = await fetch('pet-novel-page.json', { cache: 'no-store' });
        if (!r.ok) return;
        const d = await r.json();
        const seq = Number(d && d.seq) || 0;
        if (lastRemoteNovelSeq < 0) {
          lastRemoteNovelSeq = seq;
        } else if (seq > lastRemoteNovelSeq) {
          lastRemoteNovelSeq = seq;
          handleRemoteNovelEvent(d);
        }
      } catch {}
    }, 3000);
    $('#btn-novel-vocab-hits')?.addEventListener('click', () => {
      if (S.activeNovel) M.openVocabModal(S.activeNovel.title, S.activeNovelVocab);
    });
    $('#btn-novel-notes')?.addEventListener('click', () => {
      if (S.activeNovel) openNovelNotesModal({ tab: S.activeNovelNotes.length ? 'notes' : 'find' });
    });
    $('#btn-novel-notes-close')?.addEventListener('click', closeNovelNotesModal);
    $('#novel-notes-modal')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'novel-notes-modal') closeNovelNotesModal();
    });
    $('#tab-novel-find-word')?.addEventListener('click', () => switchNovelNotesTab('find'));
    $('#tab-novel-all-notes')?.addEventListener('click', () => switchNovelNotesTab('notes'));
    $('#btn-novel-word-search')?.addEventListener('click', () => searchNovelWordPages($('#inp-novel-word-search')?.value || ''));
    $('#inp-novel-word-search')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); searchNovelWordPages(e.target.value); }
    });
    $('#inp-notes-filter')?.addEventListener('input', () => renderNovelNotesList());
    $('#btn-novel-notes-new')?.addEventListener('click', () => {
      if (!S.activeNovel) return;
      openNoteComposer({
        pageIndex: S.activeNovel.pageIndex || 0,
        word: '',
        quote: ((S.activeNovelPage && S.activeNovelPage.paragraphs && S.activeNovelPage.paragraphs[0]) || '').slice(0, 180),
        note: '',
        color: 'amber',
      });
    });
    $('#btn-novel-notes-export')?.addEventListener('click', exportNovelNotesMarkdown);
    $$('#novel-note-composer .nnc-color-btn').forEach((btn) => {
      btn.addEventListener('click', () => setNoteComposerColor(btn.dataset.noteColor));
    });
    $('#btn-novel-note-save')?.addEventListener('click', saveNovelNoteFromComposer);
    $('#btn-novel-note-cancel')?.addEventListener('click', closeNoteComposer);

    $('#sel-novel-mode')?.addEventListener('change', async (e) => {
      if (!S.activeNovel) return;
      const res = await M.apiJson(`/api/media/novels/${encodeURIComponent(S.activeNovel.id)}`, {
        method: 'PATCH',
        body: { displayMode: e.target.value },
      });
      S.activeNovel = res.novel; S.activeNovelPage = res.page;
      syncActiveNovelNotesFromResponse(res);
      renderNovelDeck();
      M.notifyWallpaperUpdate(true);
    });
    $('#sel-novel-lang')?.addEventListener('change', async (e) => {
      if (!S.activeNovel) return;
      const res = await M.apiJson(`/api/media/novels/${encodeURIComponent(S.activeNovel.id)}`, {
        method: 'PATCH',
        body: { targetLang: e.target.value },
      });
      S.activeNovel = res.novel; S.activeNovelPage = res.page;
      syncActiveNovelNotesFromResponse(res);
      renderNovelDeck();
      M.notifyWallpaperUpdate(false);
    });
    $('#sel-novel-bilingual-order')?.addEventListener('change', (e) => M.applyBilingualOrderChange(e.target.value));
    $('#btn-novel-swap-order')?.addEventListener('click', () => {
      M.applyBilingualOrderChange(M.getPodcastPrefs().bilingualOrder === 'target-top' ? 'original-top' : 'target-top');
    });
    $('#chk-novel-show-vocab')?.addEventListener('change', (e) => {
      const show = Boolean(e.target.checked);
      M.savePodcastPrefs({ showVocabPanel: show });
      M.applyPodcastVocabPrefsChange({ refreshModal: true });
      M.toast(show ? '已开启词书实时捕捉面板' : '已隐藏词书实时捕捉面板');
    });
    $('#sel-novel-vocab-pos')?.addEventListener('change', (e) => {
      const pos = ['right', 'left', 'bottom'].includes(e.target.value) ? e.target.value : 'right';
      M.savePodcastPrefs({ vocabPanelPosition: pos });
      M.applyPodcastVocabPrefsChange({ refreshModal: false });
    });
    $$('#novel-vocab-config input[data-novel-vocab-state]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const states = $$('#novel-vocab-config input[data-novel-vocab-state]')
          .filter(el => el.checked)
          .map(el => el.dataset.novelVocabState)
          .filter(x => ['learning', 'unlearned', 'mastered'].includes(x));
        M.savePodcastPrefs({ vocabFilterStates: states });
        M.applyPodcastVocabPrefsChange({ refreshModal: true });
      });
    });
    $('#chk-novel-exclude-basic')?.addEventListener('change', (e) => {
      M.savePodcastPrefs({ excludeBasicWords: Boolean(e.target.checked) });
      M.applyPodcastVocabPrefsChange({ refreshModal: true });
    });
    $('#btn-novel-translate')?.addEventListener('click', () => translateNovelPages(1));
    $('#btn-novel-translate-batch')?.addEventListener('click', runOneClickNovelPretranslate);
    $('#btn-novel-patrick')?.addEventListener('click', () => { pushNovelToPatrick(true); M.toast('派大星正在同步朗读当前页'); });
  }

  Object.assign(M, {
    rematchActiveNovelVocab, syncNovelFloatBar, jumpNovelPage, resetNovelAutoTimer, seedRemoteNovelSeq, handleRemoteNovelEvent, loadNovels, renderNovelShelf, selectNovel, renderNovelDeck, openNovelNotesModal, closeNovelNotesModal, turnNovelPage, runOneClickNovelPretranslate, pushNovelToPatrick, translateNovelPages, openAppleBooksPicker, importNovelFile, bindNovelEvents,
  });
})();
