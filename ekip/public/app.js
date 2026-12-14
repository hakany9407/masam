'use strict';
// Masam Ekip istemcisi: tek sayfa, çerçevesiz.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROLE_N = { owner: 'Yönetici', maintainer: 'Sorumlu', developer: 'Geliştirici', viewer: 'İzleyici' };
const ROLE_D = { maintainer: 'işleri, sütunları ve etiketleri yönetir', developer: 'iş açar, düzenler, taşır, yorum yazar', viewer: 'yalnızca görür' };
const RANK = { viewer: 1, developer: 2, maintainer: 3, owner: 4 };
const PRI = ['Yüksek', 'Orta', 'Normal'];
const COLORS = ['#dc2626', '#ea580c', '#b45309', '#15803d', '#0e7490', '#2340c8', '#7e22ce', '#be123c', '#475569'];

const S = { user: null, projects: [], board: null, pid: null, f: { q: '', who: '', label: '', mine: false }, dragging: false, openIssue: null };

// ---------- API ----------
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Masam': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = {}; try { data = await r.json() } catch {}
  if (r.status === 401 && !url.startsWith('/api/login') && !url.startsWith('/api/me/')) { S.user = null; renderLogin(); throw new Error(data.error || 'Oturum kapandı') }
  if (!r.ok) throw new Error(data.error || 'Bir hata oluştu');
  return data;
}
function toast(msg, bad) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast on' + (bad ? ' bad' : '');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.className = 'toast', bad ? 4500 : 2200);
}
const fail = e => toast(e.message, true);

// ---------- yardımcılar ----------
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toLocaleUpperCase('tr');
const av = (u, cls = '') => u ? `<span class="av c${(u.color || 0) % 8} ${cls}" title="${esc(u.name)}">${esc(initials(u.name))}</span>` : '';
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') };
function dueTxt(due, done) {
  if (!due) return '';
  const days = Math.round((new Date(due) - new Date(today())) / 864e5);
  const txt = days === 0 ? 'Bugün' : days === 1 ? 'Yarın' : days === -1 ? 'Dün' : new Date(due).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
  return `<span class="${done ? '' : days < 0 ? 'late' : days <= 2 ? 'soon' : ''}">📅 ${txt}</span>`;
}
const when = t => new Date(t).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const can = min => S.board && RANK[S.board.role] >= RANK[min];
const isAdmin = () => S.user && S.user.role === 'admin';
function lblChip(l) { return `<span class="lbl" style="background:${esc(l.color)}">${esc(l.name)}</span>` }
function genPass() { const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from(crypto.getRandomValues(new Uint8Array(12)), b => a[b % a.length]).join('') }

// ---------- diyalog ----------
const dlg = $('#dlg');
function openDlg(html, narrow) { dlg.className = narrow ? 'narrow' : ''; dlg.innerHTML = html; if (!dlg.open) dlg.showModal(); return dlg }
function closeDlg() { if (dlg.open) dlg.close() }
dlg.addEventListener('close', () => { S.openIssue = null; dlg.innerHTML = '' });
dlg.addEventListener('click', e => { if (e.target === dlg) closeDlg(); if (e.target.closest('[data-close]')) closeDlg() });

// ---------- başlangıç ----------
async function boot() {
  const st = await api('GET', '/api/state');
  if (st.setup) return renderSetup();
  if (!st.user) return renderLogin();
  S.user = st.user; startEvents(); route();
}
function shell(on) {
  $('#top').hidden = !on;
  if (!on) return;
  const h = location.hash;
  $('#nav').innerHTML = `<a href="#/" class="${h === '' || h === '#/' || h.startsWith('#/p/') ? 'on' : ''}">Projeler</a><a href="#/bana" class="${h === '#/bana' ? 'on' : ''}">Bana atananlar</a>` +
    (isAdmin() ? `<a href="#/yonetim" class="${h.startsWith('#/yonetim') ? 'on' : ''}">Yönetim</a>` : '');
  $('#me').innerHTML = `<button id="meBtn" aria-label="Profil">${av(S.user)} ${esc(S.user.name)}</button>`;
  $('#meBtn').onclick = openProfile;
}

function renderSetup() {
  shell(false);
  $('#view').innerHTML = `<div class="auth"><form id="f"><h1>Masam Ekip kurulumu</h1><p class="sub">İlk hesap yönetici olur. Ekip üyelerini, yetkilerini ve proje atamalarını bu hesapla yönetirsiniz.</p>
  <label class="fld"><span>Adınız</span><input type="text" name="name" required autocomplete="name"></label>
  <label class="fld"><span>Kullanıcı adı</span><input type="text" name="username" required autocomplete="username" autocapitalize="off"></label>
  <label class="fld"><span>Parola (en az 8 karakter)</span><input type="password" name="password" required minlength="8" autocomplete="new-password"></label>
  <p class="err" id="err"></p><button class="btn pri">Yönetici hesabını oluştur</button></form></div>`;
  $('#f').onsubmit = async e => {
    e.preventDefault();
    try { await api('POST', '/api/setup', Object.fromEntries(new FormData(e.target))); boot() } catch (x) { $('#err').textContent = x.message }
  };
}
function renderLogin() {
  shell(false); closeDlg();
  $('#view').innerHTML = `<div class="auth"><form id="f"><h1>Masam Ekip</h1><p class="sub">Ekip panosuna giriş yapın.</p>
  <label class="fld"><span>Kullanıcı adı</span><input type="text" name="username" required autocomplete="username" autocapitalize="off" autofocus></label>
  <label class="fld"><span>Parola</span><input type="password" name="password" required autocomplete="current-password"></label>
  <p class="err" id="err"></p><button class="btn pri">Giriş yap</button>
  <p class="sub" style="margin:14px 0 0;font-size:13px">Hesabınız yoksa veya parolanızı unuttuysanız yöneticinize başvurun.</p></form></div>`;
  $('#f').onsubmit = async e => {
    e.preventDefault();
    try { const r = await api('POST', '/api/login', Object.fromEntries(new FormData(e.target))); S.user = r.user; startEvents(); route() } catch (x) { $('#err').textContent = x.message }
  };
}

// ---------- canlı güncellemeler ----------
let es, reloadT;
function startEvents() {
  if (es) es.close();
  es = new EventSource('/api/events');
  es.onmessage = e => {
    const d = JSON.parse(e.data);
    clearTimeout(reloadT);
    reloadT = setTimeout(() => {
      const h = location.hash;
      if (S.pid && d.project === S.pid && /^#\/p\/\d+$/.test(h) && !S.dragging) { loadBoard(true); if (S.openIssue) refreshNotes(S.openIssue) }
      else if (S.pid && d.project === S.pid && h.endsWith('/ayarlar')) route();
      else if (d.project == null && (h === '' || h === '#/') && d.kind === 'projects') route();
      else if (d.kind === 'members' && (h === '' || h === '#/')) route();
    }, 250);
  };
}

// ---------- yönlendirme ----------
window.addEventListener('hashchange', () => { closeDlg(); route() });
async function route() {
  if (!S.user) return;
  const h = location.hash;
  shell(true);
  let m;
  try {
    if ((m = h.match(/^#\/p\/(\d+)\/ayarlar$/))) return await renderSettings(+m[1]);
    if ((m = h.match(/^#\/p\/(\d+)(?:\/i\/(\d+))?$/))) {
      if (S.pid !== +m[1]) S.f = { q: '', who: '', label: '', mine: false };
      S.pid = +m[1]; await loadBoard(); if (m[2]) openIssue(+m[2]); return;
    }
    S.pid = null;
    if (h === '#/bana') return await renderMine();
    if (h.startsWith('#/yonetim')) return await renderAdmin(h === '#/yonetim/projeler' ? 'projects' : 'users');
    await renderHome();
  } catch (e) { $('#view').innerHTML = `<div class="page"><p class="empty">${esc(e.message)}</p><p style="text-align:center"><a href="#/">Projelere dön</a></p></div>` }
}

// ---------- projeler ----------
async function renderHome() {
  const { projects } = await api('GET', '/api/projects'); S.projects = projects;
  const act = projects.filter(p => !p.archived), arch = projects.filter(p => p.archived);
  const card = p => `<a class="pcard${p.archived ? ' arch' : ''}" href="#/p/${p.id}"><b>${esc(p.name)}</b>${p.description ? `<p>${esc(p.description)}</p>` : ''}
    <span class="meta"><span>${p.open} açık iş</span>${p.mine ? `<span>${p.mine} iş sende</span>` : ''}<span>${ROLE_N[p.my_role]}</span></span></a>`;
  $('#view').innerHTML = `<div class="page"><div class="row"><div class="grow"><h1>Projeler</h1><p class="sub">${act.length ? 'Bir proje seçip panosunu açın.' : ''}</p></div>
    ${isAdmin() ? '<button class="btn pri" id="newP">Yeni proje</button>' : ''}</div>
    ${act.length ? `<div class="grid">${act.map(card).join('')}</div>` : `<p class="empty">${isAdmin() ? 'Henüz proje yok. “Yeni proje” ile başlayın.' : 'Henüz bir projeye eklenmediniz. Yöneticiniz sizi projeye eklediğinde burada görünür.'}</p>`}
    ${arch.length ? `<h2>Arşiv</h2><div class="grid">${arch.map(card).join('')}</div>` : ''}</div>`;
  if ($('#newP')) $('#newP').onclick = newProjectDlg;
}
function newProjectDlg() {
  openDlg(`<form id="f"><div class="dh"><h2>Yeni proje</h2><button type="button" class="iconbtn" data-close aria-label="Kapat">×</button></div><div class="db">
    <label class="fld"><span>Proje adı</span><input type="text" name="name" required maxlength="80"></label>
    <label class="fld"><span>Açıklama</span><input type="text" name="description" maxlength="500"></label>
    <p class="sub">Yapılacak, Devam ediyor, İncelemede ve Tamamlandı sütunlarıyla açılır. Sonra ayarlardan değiştirebilirsiniz.</p></div>
    <div class="df"><button type="button" class="btn" data-close>Vazgeç</button><button class="btn pri">Oluştur</button></div></form>`, true);
  $('#f').onsubmit = async e => {
    e.preventDefault();
    try { const r = await api('POST', '/api/projects', Object.fromEntries(new FormData(e.target))); closeDlg(); location.hash = `#/p/${r.id}/ayarlar` } catch (x) { fail(x) }
  };
}

// ---------- pano ----------
async function loadBoard(silent) {
  const b = await api('GET', `/api/projects/${S.pid}/board`);
  S.board = b;
  if (!silent || !$('#board')) renderBoard(); else renderColumns();
}
function renderBoard() {
  const b = S.board, p = b.project;
  $('#view').innerHTML = `<div class="bhead"><h1>${esc(p.name)}</h1><span class="role">${ROLE_N[b.role]}</span>${p.archived ? '<span class="role">Arşivde</span>' : ''}
    <span class="grow"></span>${can('developer') ? '<button class="btn pri" id="newI">Yeni iş</button>' : ''}<a class="btn" href="#/p/${p.id}/ayarlar">Ayarlar</a></div>
    <div class="filters"><input type="search" id="fq" placeholder="Ara: başlık, #numara" value="${esc(S.f.q)}" aria-label="Ara">
    <select id="fwho" aria-label="Atanan kişi"><option value="">Herkes</option><option value="none">Atanmamış</option>${b.members.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>
    <select id="flbl" aria-label="Etiket"><option value="">Tüm etiketler</option>${b.labels.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select>
    <label class="chk"><input type="checkbox" id="fmine"${S.f.mine ? ' checked' : ''}> Sadece bana atananlar</label></div>
    <div class="board" id="board"></div>`;
  $('#fwho').value = S.f.who; $('#flbl').value = S.f.label;
  $('#fq').oninput = e => { S.f.q = e.target.value; renderColumns() };
  $('#fwho').onchange = e => { S.f.who = e.target.value; renderColumns() };
  $('#flbl').onchange = e => { S.f.label = e.target.value; renderColumns() };
  $('#fmine').onchange = e => { S.f.mine = e.target.checked; renderColumns() };
  if ($('#newI')) $('#newI').onclick = () => openIssue(null);
  renderColumns();
}
function visible(i) {
  const f = S.f, q = f.q.trim().toLocaleLowerCase('tr');
  if (q && !(i.title.toLocaleLowerCase('tr').includes(q) || ('#' + i.iid) === q || i.description.toLocaleLowerCase('tr').includes(q))) return false;
  if (f.who === 'none' && i.assignee_id) return false;
  if (f.who && f.who !== 'none' && i.assignee_id !== +f.who) return false;
  if (f.label && !i.labels.includes(+f.label)) return false;
  if (f.mine && i.assignee_id !== S.user.id) return false;
  return true;
}
function cardHtml(i, col) {
  const b = S.board, u = b.members.find(m => m.id === i.assignee_id);
  const labels = i.labels.map(id => b.labels.find(l => l.id === id)).filter(Boolean);
  return `<li class="card p${i.priority}${col.is_done ? ' isdone' : ''}" data-id="${i.id}" ${can('developer') ? 'draggable="true"' : ''} tabindex="0">
    ${labels.length ? `<div class="lbls">${labels.map(lblChip).join('')}</div>` : ''}<div class="t">${esc(i.title)}</div>
    <div class="m"><span>#${i.iid}</span>${dueTxt(i.due, col.is_done)}${i.priority < 2 ? `<span>${PRI[i.priority]}</span>` : ''}${i.weight != null ? `<span title="Ağırlık">⚖ ${i.weight}</span>` : ''}${i.comments ? `<span>💬 ${i.comments}</span>` : ''}${i.description ? '<span title="Açıklama var">≡</span>' : ''}${av(u)}</div></li>`;
}
function renderColumns() {
  const b = S.board, el = $('#board'); if (!el) return;
  const sx = el.scrollLeft;
  el.innerHTML = b.columns.map(c => {
    const all = b.issues.filter(i => i.column_id === c.id), list = all.filter(visible);
    return `<section class="col" data-col="${c.id}"><div class="chead"><span class="grow">${esc(c.name)}</span>${c.is_done ? '<span class="done">✓ bitti</span>' : ''}
      <span class="n${c.wip && all.length > c.wip ? ' wip' : ''}" title="${c.wip ? 'Sınır: ' + c.wip : ''}">${list.length !== all.length ? list.length + '/' : ''}${all.length}${c.wip ? ' / ' + c.wip : ''}</span>
      ${can('developer') ? `<button class="iconbtn" data-add="${c.id}" aria-label="${esc(c.name)} sütununa iş ekle">+</button>` : ''}</div>
      <ul class="cards">${list.map(i => cardHtml(i, c)).join('')}</ul></section>`;
  }).join('') || '<p class="empty">Bu projede sütun yok. Ayarlardan ekleyin.</p>';
  el.scrollLeft = sx;
}
// pano olayları (bir kez bağlanır)
document.addEventListener('click', e => {
  const add = e.target.closest('[data-add]');
  if (add) return quickAdd(+add.dataset.add);
  const card = e.target.closest('.board .card');
  if (card) openIssue(+card.dataset.id);
});
document.addEventListener('keydown', e => {
  const card = e.target.closest && e.target.closest('.board .card');
  if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openIssue(+card.dataset.id) }
});
function quickAdd(colId) {
  const col = $(`.col[data-col="${colId}"]`); if (!col || $('.quick', col)) return;
  const f = document.createElement('form'); f.className = 'quick';
  f.innerHTML = `<textarea placeholder="İş başlığı (Enter ile ekle)" required maxlength="300"></textarea><div class="row" style="margin-top:6px"><button class="btn pri sm">Ekle</button><button type="button" class="btn sm ghost">Vazgeç</button></div>`;
  col.insertBefore(f, $('.cards', col));
  const ta = $('textarea', f); ta.focus();
  $('.ghost', f).onclick = () => f.remove();
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); f.requestSubmit() } if (e.key === 'Escape') f.remove() };
  f.onsubmit = async e => {
    e.preventDefault(); const title = ta.value.trim(); if (!title) return;
    try {
      const r = await api('POST', `/api/projects/${S.pid}/issues`, { title, column_id: colId, assignee_id: S.f.mine ? S.user.id : (+S.f.who || null) });
      S.board.issues.unshift({ ...r.issue, comments: 0 }); renderColumns(); quickAdd(colId);
    } catch (x) { fail(x) }
  };
}

// sürükle bırak
let dragId = null;
document.addEventListener('dragstart', e => {
  const c = e.target.closest && e.target.closest('.board .card'); if (!c) return;
  dragId = +c.dataset.id; S.dragging = true; c.classList.add('drag');
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragId));
});
document.addEventListener('dragend', () => { S.dragging = false; dragId = null; $$('.drag,.over').forEach(x => x.classList.remove('drag', 'over')) });
document.addEventListener('dragover', e => {
  const col = e.target.closest && e.target.closest('.board .col'); if (!col || dragId == null) return;
  e.preventDefault(); $$('.col.over').forEach(x => x !== col && x.classList.remove('over')); col.classList.add('over');
});
document.addEventListener('drop', async e => {
  const col = e.target.closest && e.target.closest('.board .col'); if (!col || dragId == null) return;
  e.preventDefault();
  const colId = +col.dataset.col, it = S.board.issues.find(i => i.id === dragId); if (!it) return;
  // bırakılan yere göre konum: imlecin altındaki ilk kartın önüne
  const cards = $$('.card', col).filter(c => +c.dataset.id !== dragId);
  const after = cards.find(c => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2 });
  const posOf = el => S.board.issues.find(i => i.id === +el.dataset.id).pos;
  const idx = after ? cards.indexOf(after) : cards.length;
  const prev = idx > 0 ? posOf(cards[idx - 1]) : null, next = after ? posOf(after) : null;
  const pos = prev == null && next == null ? 1 : prev == null ? next - 1 : next == null ? prev + 1 : (prev + next) / 2;
  const old = { column_id: it.column_id, pos: it.pos };
  Object.assign(it, { column_id: colId, pos }); S.board.issues.sort((a, b) => a.pos - b.pos);
  S.dragging = false; renderColumns();
  const c = S.board.columns.find(c => c.id === colId);
  if (c.wip && S.board.issues.filter(i => i.column_id === colId).length > c.wip) toast(`“${c.name}” sütununun sınırı (${c.wip}) aşıldı`, true);
  try { await api('PUT', `/api/issues/${it.id}`, { column_id: colId, pos }) } catch (x) { Object.assign(it, old); renderColumns(); fail(x) }
});

// ---------- iş ayrıntısı ----------
async function openIssue(id) {
  const b = S.board; let it, notes = [];
  if (id) {
    try { const r = await api('GET', `/api/issues/${id}`); it = r.issue; notes = r.notes } catch (x) { return fail(x) }
  } else it = { title: '', description: '', column_id: b.columns[0]?.id, assignee_id: S.f.mine ? S.user.id : (+S.f.who || null), priority: 2, due: '', labels: S.f.label ? [+S.f.label] : [], weight: null };
  S.openIssue = id || null;
  const ed = can('developer'), dis = ed ? '' : ' disabled';
  openDlg(`<form id="f"><div class="dh"><h2>${id ? `#${it.iid}` : 'Yeni iş'}</h2>${id && (can('maintainer') || it.created_by === S.user.id) ? '<button type="button" class="btn sm danger" id="del">Sil</button>' : ''}<button type="button" class="iconbtn" data-close aria-label="Kapat">×</button></div>
  <div class="db issue"><div>
    <label class="fld"><span>Başlık</span><input type="text" name="title" required maxlength="300" value="${esc(it.title)}"${dis}></label>
    <label class="fld"><span>Açıklama</span><textarea name="description" rows="6" maxlength="20000"${dis}>${esc(it.description)}</textarea></label>
    ${id ? `<h2 style="margin-top:8px">Etkinlik ve yorumlar</h2><ul class="notes" id="notes">${notesHtml(notes)}</ul>
    ${ed ? `<div class="fld" style="margin-top:12px"><textarea id="cm" rows="2" placeholder="Yorum yazın…" maxlength="10000"></textarea></div><button type="button" class="btn sm" id="cmBtn">Yorum ekle</button>` : ''}` : ''}
  </div><div class="side">
    <label class="fld"><span>Sütun</span><select name="column_id"${dis}>${b.columns.map(c => `<option value="${c.id}"${c.id === it.column_id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label class="fld"><span>Atanan kişi</span><select name="assignee_id"${dis}><option value="">Atanmamış</option>${b.members.filter(m => m.role !== 'viewer').map(m => `<option value="${m.id}"${m.id === it.assignee_id ? ' selected' : ''}>${esc(m.name)}${m.id === S.user.id ? ' (ben)' : ''}</option>`).join('')}</select></label>
    <label class="fld"><span>Öncelik</span><select name="priority"${dis}>${PRI.map((p, i) => `<option value="${i}"${i === it.priority ? ' selected' : ''}>${p}</option>`).join('')}</select></label>
    <label class="fld"><span>Bitiş tarihi</span><input type="date" name="due" value="${esc(it.due)}"${dis}></label>
    <label class="fld"><span>Ağırlık (iş büyüklüğü)</span><input type="number" name="weight" min="0" max="999" value="${it.weight ?? ''}"${dis}></label>
    <div class="fld"><span>Etiketler</span><div class="ltoggle">${b.labels.map(l => `<label><input type="checkbox" name="labels" value="${l.id}"${it.labels.includes(l.id) ? ' checked' : ''}${dis}><span style="--c:${esc(l.color)}">${esc(l.name)}</span></label>`).join('') || '<small class="sub">Etiket yok</small>'}</div></div>
    ${id ? `<p class="sub" style="font-size:12px">Açılış: ${when(it.created)}<br>Son değişiklik: ${when(it.updated)}</p>` : ''}
  </div></div>
  ${ed ? `<div class="df"><button type="button" class="btn" data-close>Vazgeç</button><button class="btn pri">${id ? 'Kaydet' : 'İş oluştur'}</button></div>` : ''}</form>`);
  paintLabels();
  $$('.ltoggle input', dlg).forEach(x => x.onchange = paintLabels);
  if (!id) $('[name=title]', dlg).focus();
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target), d = Object.fromEntries(fd); d.labels = fd.getAll('labels').map(Number);
    d.assignee_id = d.assignee_id ? +d.assignee_id : null; d.column_id = +d.column_id; d.priority = +d.priority;
    try {
      if (id) await api('PUT', `/api/issues/${id}`, { ...d, updated: it.updated });
      else await api('POST', `/api/projects/${S.pid}/issues`, d);
      closeDlg(); toast(id ? 'Kaydedildi' : 'İş oluşturuldu'); loadBoard(true);
    } catch (x) { fail(x) }
  };
  if ($('#del')) $('#del').onclick = async () => {
    if (!confirm(`#${it.iid} “${it.title}” silinsin mi? Bu geri alınamaz.`)) return;
    try { await api('DELETE', `/api/issues/${id}`); closeDlg(); toast('İş silindi'); loadBoard(true) } catch (x) { fail(x) }
  };
  if ($('#cmBtn')) $('#cmBtn').onclick = async () => {
    const body = $('#cm').value.trim(); if (!body) return;
    try { await api('POST', `/api/issues/${id}/comments`, { body }); $('#cm').value = ''; refreshNotes(id) } catch (x) { fail(x) }
  };
  $('#notes')?.addEventListener('click', async e => {
    const b = e.target.closest('[data-delnote]'); if (!b || !confirm('Yorum silinsin mi?')) return;
    try { await api('DELETE', `/api/comments/${b.dataset.delnote}`); refreshNotes(id) } catch (x) { fail(x) }
  });
}
function paintLabels() {
  $$('.ltoggle label', dlg).forEach(l => { const s = $('span', l), on = $('input', l).checked, c = s.style.getPropertyValue('--c'); s.style.background = on ? c : ''; s.style.borderColor = on ? c : '' });
}
function notesHtml(notes) {
  return notes.map(n => n.system
    ? `<li class="sys">• <b>${esc(n.user_name || 'Silinmiş kullanıcı')}</b>&nbsp;${esc(n.body)} <time>${when(n.created)}</time></li>`
    : `<li>${av({ name: n.user_name || '?', color: n.user_color })}<div class="bub"><span class="who">${esc(n.user_name || 'Silinmiş kullanıcı')}</span><time>${when(n.created)}</time>
       ${n.user_id === S.user.id || can('maintainer') ? `<button type="button" class="iconbtn" style="float:right;font-size:14px" data-delnote="${n.id}" aria-label="Yorumu sil">×</button>` : ''}<div>${esc(n.body)}</div></div></li>`).join('');
}
async function refreshNotes(id) {
  if (S.openIssue !== id || !$('#notes')) return;
  try { const r = await api('GET', `/api/issues/${id}`); $('#notes').innerHTML = notesHtml(r.notes) } catch {}
}

// ---------- bana atananlar ----------
async function renderMine() {
  const { issues } = await api('GET', '/api/my-issues');
  const open = issues.filter(i => !i.is_done), done = issues.filter(i => i.is_done).slice(0, 20);
  const row = i => `<a class="card p${i.priority}${i.is_done ? ' isdone' : ''}" href="#/p/${i.project_id}/i/${i.id}" style="text-decoration:none;color:inherit"><div class="t">${esc(i.title)}</div>
    <div class="m"><span>${esc(i.project_name)} #${i.iid}</span><span class="tag">${esc(i.column_name)}</span>${dueTxt(i.due, i.is_done)}</div></a>`;
  $('#view').innerHTML = `<div class="page"><h1>Bana atananlar</h1><p class="sub">${open.length} açık iş, tüm projelerden. Tarihi yakın olanlar üstte.</p>
    <div class="mine">${open.map(row).join('') || '<p class="empty">Üzerinizde açık iş yok.</p>'}</div>
    ${done.length ? `<h2>Son tamamlananlar</h2><div class="mine">${done.map(row).join('')}</div>` : ''}</div>`;
}

// ---------- proje ayarları ----------
async function renderSettings(pid) {
  S.pid = pid;
  const b = await api('GET', `/api/projects/${pid}/board`); S.board = b;
  const p = b.project, man = can('maintainer'), dis = man ? '' : ' disabled';
  let users = [];
  if (isAdmin()) users = (await api('GET', '/api/users')).users.filter(u => u.active);
  const memberIds = new Set(b.members.filter(m => m.role !== 'owner' || m.user_role !== 'admin').map(m => m.id));
  $('#view').innerHTML = `<div class="page"><p><a href="#/p/${pid}">← Panoya dön</a></p><h1>${esc(p.name)} ayarları</h1><p class="sub">Rolünüz: ${ROLE_N[b.role]}</p>
  <h2>Genel</h2><form id="gen" class="list" style="padding:14px"><label class="fld"><span>Proje adı</span><input type="text" name="name" value="${esc(p.name)}" maxlength="80"${dis}></label>
    <label class="fld"><span>Açıklama</span><input type="text" name="description" value="${esc(p.description)}" maxlength="500"${dis}></label>${man ? '<button class="btn pri sm">Kaydet</button>' : ''}</form>

  <h2>Üyeler ve yetkiler</h2>
  <p class="sub">${isAdmin() ? 'Kimin bu projeyi göreceğini ve ne yapabileceğini siz belirlersiniz. Yöneticiler tüm projeleri görür.' : 'Üyeleri yalnızca yönetici değiştirebilir.'}<br>
   <small>Sorumlu: ${ROLE_D.maintainer}. Geliştirici: ${ROLE_D.developer}. İzleyici: ${ROLE_D.viewer}.</small></p>
  <ul class="list" id="mem">${b.members.map(m => `<li>${av(m)}<span class="grow">${esc(m.name)} <small class="sub">@${esc(m.username)}</small></span>
     ${m.user_role === 'admin' && !memberIds.has(m.id) ? '<span class="tag admin">Yönetici</span>' : isAdmin() ? `<select data-role="${m.id}" style="width:auto">${['maintainer', 'developer', 'viewer'].map(r => `<option value="${r}"${m.role === r ? ' selected' : ''}>${ROLE_N[r]}</option>`).join('')}</select>
     <button class="btn sm danger" data-rm="${m.id}">Çıkar</button>` : `<span class="tag">${ROLE_N[m.role]}</span>`}</li>`).join('')}</ul>
  ${isAdmin() ? `<form id="addm" class="row" style="margin-top:10px"><select name="uid" style="width:auto" required><option value="">Üye ekle…</option>${users.filter(u => !b.members.some(m => m.id === u.id && memberIds.has(u.id)) && u.role !== 'admin').map(u => `<option value="${u.id}">${esc(u.name)} (@${esc(u.username)})</option>`).join('')}</select>
    <select name="role" style="width:auto">${['developer', 'maintainer', 'viewer'].map(r => `<option value="${r}">${ROLE_N[r]}</option>`).join('')}</select><button class="btn sm">Ekle</button>
    <a href="#/yonetim" class="btn sm ghost">Yeni kullanıcı oluştur</a></form>` : ''}

  <h2>Pano sütunları</h2>
  <ul class="list" id="cols">${b.columns.map((c, i) => `<li data-c="${c.id}"><input type="text" value="${esc(c.name)}" data-k="name" maxlength="60" class="grow" aria-label="Sütun adı"${dis}>
     <label class="chk" title="Bu sütundaki işler tamamlanmış sayılır"><input type="checkbox" data-k="is_done"${c.is_done ? ' checked' : ''}${dis}> Bitti</label>
     <label class="chk" title="Sütundaki en fazla iş sayısı (0 = sınırsız)">Sınır <input type="number" min="0" max="999" value="${c.wip}" data-k="wip" style="width:64px"${dis}></label>
     ${man ? `<button class="iconbtn" data-mv="-1" aria-label="Sola al"${i === 0 ? ' disabled' : ''}>↑</button><button class="iconbtn" data-mv="1" aria-label="Sağa al"${i === b.columns.length - 1 ? ' disabled' : ''}>↓</button><button class="btn sm danger" data-delc>Sil</button>` : ''}</li>`).join('')}</ul>
  ${man ? `<form id="addc" class="row" style="margin-top:10px"><input type="text" name="name" placeholder="Yeni sütun adı" required maxlength="60" style="max-width:260px"><button class="btn sm">Sütun ekle</button></form>` : ''}

  <h2>Etiketler</h2>
  <ul class="list" id="lbls">${b.labels.map(l => `<li data-l="${l.id}"><input type="color" value="${esc(l.color)}" data-k="color" aria-label="Renk"${dis}><input type="text" value="${esc(l.name)}" data-k="name" maxlength="40" class="grow" aria-label="Etiket adı"${dis}>${man ? '<button class="btn sm danger" data-dell>Sil</button>' : ''}</li>`).join('') || '<li class="sub">Etiket yok</li>'}</ul>
  ${man ? `<form id="addl" class="row" style="margin-top:10px"><input type="color" name="color" value="${COLORS[b.labels.length % COLORS.length]}" aria-label="Renk" style="width:40px;height:36px;padding:0"><input type="text" name="name" placeholder="Yeni etiket" required maxlength="40" style="max-width:220px"><button class="btn sm">Etiket ekle</button></form>` : ''}

  ${isAdmin() ? `<h2>Masam’dan içe aktar</h2><p class="sub">Kişisel Masam uygulamanızdaki “Dışa aktar” ile aldığınız JSON dosyasını seçin. İşler bu projeye eklenir; Masam’daki ekip üyesi adı burada bir kullanıcının adıyla aynıysa iş ona atanır.</p>
  <div class="row"><input type="file" id="impf" accept=".json,application/json"><button class="btn sm" id="impb">İçe aktar</button></div>
  <h2>Proje</h2><div class="row"><button class="btn" id="arch">${p.archived ? 'Arşivden çıkar' : 'Projeyi arşivle'}</button>${p.archived ? '<button class="btn danger" id="delp">Projeyi kalıcı olarak sil</button>' : ''}</div>` : ''}
  </div>`;

  if (man) $('#gen').onsubmit = async e => { e.preventDefault(); try { await api('PUT', `/api/projects/${pid}`, Object.fromEntries(new FormData(e.target))); toast('Kaydedildi') } catch (x) { fail(x) } };
  $('#mem').onchange = async e => { const s = e.target.closest('[data-role]'); if (!s) return; try { await api('PUT', `/api/projects/${pid}/members/${s.dataset.role}`, { role: s.value }); toast('Yetki güncellendi') } catch (x) { fail(x) } };
  $('#mem').onclick = async e => {
    const r = e.target.closest('[data-rm]'); if (!r) return;
    if (!confirm('Bu kişi projeden çıkarılsın mı? Üzerindeki işlerin ataması kaldırılır.')) return;
    try { await api('DELETE', `/api/projects/${pid}/members/${r.dataset.rm}`); renderSettings(pid) } catch (x) { fail(x) }
  };
  if ($('#addm')) $('#addm').onsubmit = async e => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); try { await api('PUT', `/api/projects/${pid}/members/${d.uid}`, { role: d.role }); renderSettings(pid) } catch (x) { fail(x) } };
  if (!man) return;
  $('#cols').onchange = async e => {
    const li = e.target.closest('[data-c]'), k = e.target.dataset.k; if (!li || !k) return;
    const v = k === 'is_done' ? e.target.checked : k === 'wip' ? +e.target.value : e.target.value;
    try { await api('PUT', `/api/columns/${li.dataset.c}`, { [k]: v }); toast('Kaydedildi') } catch (x) { fail(x) }
  };
  $('#cols').onclick = async e => {
    const li = e.target.closest('[data-c]'); if (!li) return;
    const id = +li.dataset.c, i = b.columns.findIndex(c => c.id === id);
    try {
      if (e.target.closest('[data-delc]')) { if (!confirm('Sütun silinsin mi?')) return; await api('DELETE', `/api/columns/${id}`); return renderSettings(pid) }
      const mv = e.target.closest('[data-mv]'); if (!mv) return;
      const j = i + +mv.dataset.mv, o = b.columns[j]; if (!o) return;
      await api('PUT', `/api/columns/${id}`, { pos: o.pos }); await api('PUT', `/api/columns/${o.id}`, { pos: b.columns[i].pos }); renderSettings(pid);
    } catch (x) { fail(x) }
  };
  $('#addc').onsubmit = async e => { e.preventDefault(); try { await api('POST', `/api/projects/${pid}/columns`, Object.fromEntries(new FormData(e.target))); renderSettings(pid) } catch (x) { fail(x) } };
  $('#lbls').onchange = async e => { const li = e.target.closest('[data-l]'), k = e.target.dataset.k; if (!li || !k) return; try { await api('PUT', `/api/labels/${li.dataset.l}`, { [k]: e.target.value }); toast('Kaydedildi') } catch (x) { fail(x) } };
  $('#lbls').onclick = async e => { const li = e.target.closest('[data-l]'); if (!li || !e.target.closest('[data-dell]') || !confirm('Etiket silinsin mi? İşlerden de kaldırılır.')) return; try { await api('DELETE', `/api/labels/${li.dataset.l}`); renderSettings(pid) } catch (x) { fail(x) } };
  $('#addl').onsubmit = async e => { e.preventDefault(); try { await api('POST', `/api/projects/${pid}/labels`, Object.fromEntries(new FormData(e.target))); renderSettings(pid) } catch (x) { fail(x) } };
  if (!isAdmin()) return;
  $('#impb').onclick = async () => {
    const f = $('#impf').files[0]; if (!f) return toast('Önce bir dosya seçin', true);
    let data; try { data = JSON.parse(await f.text()) } catch { return toast('Dosya okunamadı: geçerli bir JSON değil', true) }
    try {
      const r = await api('POST', `/api/projects/${pid}/import`, data);
      toast(`${r.imported} iş aktarıldı`);
      if (r.unmatched.length) alert(`Şu Masam ekip üyeleri bu projede bir kullanıcıyla eşleşmedi; işleri atanmamış olarak eklendi:\n\n${r.unmatched.join('\n')}\n\nKullanıcıyı oluşturup projeye ekledikten sonra işleri ona atayabilirsiniz.`);
    } catch (x) { fail(x) }
  };
  $('#arch').onclick = async () => { try { await api('PUT', `/api/projects/${pid}`, { archived: !p.archived }); renderSettings(pid) } catch (x) { fail(x) } };
  if ($('#delp')) $('#delp').onclick = async () => {
    if (prompt(`Projeyi ve tüm işlerini kalıcı olarak silmek için proje adını yazın: ${p.name}`) !== p.name) return;
    try { await api('DELETE', `/api/projects/${pid}`); location.hash = '#/' } catch (x) { fail(x) }
  };
}

// ---------- yönetim ----------
async function renderAdmin(tab) {
  if (!isAdmin()) { location.hash = '#/'; return }
  const [{ users }, { projects }] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/projects')]);
  S.projects = projects;
  const tabs = `<div class="tabs"><a href="#/yonetim" class="${tab === 'users' ? 'on' : ''}">Kullanıcılar</a><a href="#/yonetim/projeler" class="${tab === 'projects' ? 'on' : ''}">Projeler</a></div>`;
  if (tab === 'users') {
    $('#view').innerHTML = `<div class="page"><div class="row"><div class="grow"><h1>Yönetim</h1><p class="sub">Ekip üyelerinin hesaplarını, yetkilerini ve proje atamalarını buradan yönetirsiniz.</p></div><button class="btn pri" id="newU">Kullanıcı ekle</button></div>${tabs}
    <table class="tbl"><thead><tr><th>Kişi</th><th>Yetki</th><th class="hide-sm">Projeler</th><th></th></tr></thead><tbody>
    ${users.map(u => `<tr class="${u.active ? '' : 'off'}"><td><div class="who">${av(u)}<div>${esc(u.name)}<br><small>@${esc(u.username)}${u.active ? '' : ' · devre dışı'}</small></div></div></td>
      <td>${u.role === 'admin' ? '<span class="tag admin">Yönetici</span>' : '<span class="tag">Üye</span>'}</td>
      <td class="hide-sm">${u.role === 'admin' ? '<small>Tüm projeler</small>' : u.projects.map(p => `<span class="tag">${esc(p.name)} · ${ROLE_N[p.role]}</span>`).join('') || '<small>Projesi yok</small>'}</td>
      <td style="text-align:right"><button class="btn sm" data-edit="${u.id}">Düzenle</button></td></tr>`).join('')}</tbody></table>
    <p class="sub" style="margin-top:16px"><a href="/api/backup" download>Tüm verinin yedeğini indir (JSON)</a></p></div>`;
    $('#newU').onclick = () => userDlg(null, projects);
    $('.tbl').onclick = e => { const b = e.target.closest('[data-edit]'); if (b) userDlg(users.find(u => u.id === +b.dataset.edit), projects) };
  } else {
    $('#view').innerHTML = `<div class="page"><div class="row"><div class="grow"><h1>Yönetim</h1><p class="sub">Projeleri oluşturun, üyelerini ve rollerini ayarlayın.</p></div><button class="btn pri" id="newP">Yeni proje</button></div>${tabs}
    <table class="tbl"><thead><tr><th>Proje</th><th>Üyeler</th><th class="hide-sm">Açık iş</th><th></th></tr></thead><tbody>
    ${projects.map(p => { const ms = users.filter(u => u.projects.some(x => x.id === p.id)); return `<tr class="${p.archived ? 'off' : ''}"><td><a href="#/p/${p.id}">${esc(p.name)}</a>${p.archived ? ' <small>(arşivde)</small>' : ''}</td>
      <td>${ms.map(u => av(u)).join(' ') || '<small>Üye yok</small>'}</td><td class="hide-sm">${p.open}</td><td style="text-align:right"><a class="btn sm" href="#/p/${p.id}/ayarlar">Üyeler ve ayarlar</a></td></tr>` }).join('')}</tbody></table></div>`;
    $('#newP').onclick = newProjectDlg;
  }
}
function userDlg(u, projects) {
  const act = projects.filter(p => !p.archived), mine = new Map((u?.projects || []).map(p => [p.id, p.role]));
  openDlg(`<form id="f"><div class="dh"><h2>${u ? esc(u.name) : 'Kullanıcı ekle'}</h2><button type="button" class="iconbtn" data-close aria-label="Kapat">×</button></div><div class="db">
    <div class="row"><label class="fld grow"><span>Ad soyad</span><input type="text" name="name" value="${esc(u?.name || '')}" required maxlength="80"></label>
    <label class="fld grow"><span>Kullanıcı adı</span><input type="text" name="username" value="${esc(u?.username || '')}" required maxlength="40" autocapitalize="off"${u ? ' disabled' : ''}></label></div>
    <div class="row"><label class="fld grow"><span>${u ? 'Yeni parola (değiştirmek için)' : 'Parola'}</span><input type="text" name="password" ${u ? '' : 'required'} minlength="8" autocomplete="off" value="${u ? '' : genPass()}"></label>
    <button type="button" class="btn sm" id="gp" style="margin-top:8px">Üret</button></div>
    <div class="row"><label class="fld grow"><span>Yetki</span><select name="role"><option value="member">Üye: yalnızca atandığı projeleri görür</option><option value="admin"${u?.role === 'admin' ? ' selected' : ''}>Yönetici: tüm projeler, kullanıcılar ve yetkiler</option></select></label>
    ${u ? `<label class="chk" style="margin-top:10px"><input type="checkbox" name="active"${u.active ? ' checked' : ''}> Hesap etkin</label>` : ''}</div>
    <div class="fld"><span>Proje atamaları</span><ul class="list">${act.map(p => `<li><span class="grow">${esc(p.name)}</span><select data-p="${p.id}" style="width:auto"><option value="">Erişimi yok</option>${['developer', 'maintainer', 'viewer'].map(r => `<option value="${r}"${mine.get(p.id) === r ? ' selected' : ''}>${ROLE_N[r]}</option>`).join('')}</select></li>`).join('') || '<li class="sub">Henüz proje yok</li>'}</ul>
    <small class="sub">Sorumlu: ${ROLE_D.maintainer}. Geliştirici: ${ROLE_D.developer}. İzleyici: ${ROLE_D.viewer}. Yöneticiler tüm projelere erişir.</small></div>
    ${u ? '' : '<p class="sub">Kullanıcı adını ve parolayı kişiye iletin; ilk girişten sonra parolasını profil menüsünden değiştirebilir.</p>'}</div>
    <div class="df"><button type="button" class="btn" data-close>Vazgeç</button><button class="btn pri">${u ? 'Kaydet' : 'Oluştur'}</button></div></form>`);
  $('#gp').onclick = () => { $('[name=password]', dlg).value = genPass() };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target), d = Object.fromEntries(fd);
    const assigns = $$('[data-p]', dlg).map(s => ({ id: +s.dataset.p, role: s.value }));
    try {
      if (!u) {
        await api('POST', '/api/users', { ...d, projects: assigns.filter(a => a.role) });
        toast('Kullanıcı oluşturuldu');
      } else {
        await api('PUT', `/api/users/${u.id}`, { name: d.name, role: d.role, active: fd.has('active'), password: d.password || undefined });
        for (const a of assigns) {
          const was = mine.get(a.id) || '';
          if (a.role === was) continue;
          if (a.role) await api('PUT', `/api/projects/${a.id}/members/${u.id}`, { role: a.role });
          else await api('DELETE', `/api/projects/${a.id}/members/${u.id}`);
        }
        toast('Kaydedildi');
      }
      closeDlg(); renderAdmin('users');
    } catch (x) { fail(x) }
  };
}

// ---------- profil ----------
function openProfile() {
  const u = S.user;
  openDlg(`<form id="f"><div class="dh"><h2>Profil</h2><button type="button" class="iconbtn" data-close aria-label="Kapat">×</button></div><div class="db">
    <p class="sub">@${esc(u.username)} · ${u.role === 'admin' ? 'Yönetici' : 'Üye'}</p>
    <label class="fld"><span>Görünen ad</span><input type="text" name="name" value="${esc(u.name)}" maxlength="80"></label>
    <div class="fld"><span>Renk</span><div class="row">${[0, 1, 2, 3, 4, 5, 6, 7].map(c => `<label><input type="radio" name="color" value="${c}"${u.color === c ? ' checked' : ''}> <span class="av c${c}">${esc(initials(u.name))}</span></label>`).join('')}</div></div>
    <button class="btn sm">Kaydet</button>
    <h2>Parola değiştir</h2>
    <label class="fld"><span>Mevcut parola</span><input type="password" id="op" autocomplete="current-password"></label>
    <label class="fld"><span>Yeni parola (en az 8 karakter)</span><input type="password" id="np" minlength="8" autocomplete="new-password"></label>
    <button type="button" class="btn sm" id="pw">Parolayı değiştir</button></div>
    <div class="df"><button type="button" class="btn danger" id="out">Çıkış yap</button></div></form>`, true);
  $('#f').onsubmit = async e => {
    e.preventDefault();
    try { const r = await api('PUT', '/api/me', Object.fromEntries(new FormData(e.target))); S.user = r.user; shell(true); toast('Kaydedildi') } catch (x) { fail(x) }
  };
  $('#pw').onclick = async () => {
    try { await api('POST', '/api/me/password', { old: $('#op').value, new: $('#np').value }); $('#op').value = $('#np').value = ''; toast('Parola değişti') } catch (x) { fail(x) }
  };
  $('#out').onclick = async () => { await api('POST', '/api/logout').catch(() => {}); S.user = null; es?.close(); closeDlg(); location.hash = ''; renderLogin() };
}

boot().catch(e => { $('#view').innerHTML = `<p class="empty">Sunucuya ulaşılamadı: ${esc(e.message)}</p>` });
