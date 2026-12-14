// Masam Ekip: ekip için kendi sunucunuzda çalışan kanban panosu.
// Bağımlılık yok: yalnızca Node.js 22.13+ (yerleşik node:sqlite) gerekir.
'use strict';
process.removeAllListeners('warning');
process.on('warning', w => { if (w.name !== 'ExperimentalWarning') console.warn(w) });

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const SECURE_COOKIE = process.env.COOKIE_SECURE === '1';
const SESSION_DAYS = 30;

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'masam-ekip.db'));
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  pass TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', active INTEGER NOT NULL DEFAULT 1,
  color INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS projects(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0, next_iid INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members(
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'developer', PRIMARY KEY(project_id,user_id));
CREATE TABLE IF NOT EXISTS columns(
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, pos REAL NOT NULL, is_done INTEGER NOT NULL DEFAULT 0, wip INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS labels(
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#6b7280');
CREATE TABLE IF NOT EXISTS issues(
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  iid INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  column_id INTEGER NOT NULL REFERENCES columns(id), pos REAL NOT NULL,
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL, priority INTEGER NOT NULL DEFAULT 2,
  due TEXT NOT NULL DEFAULT '', labels TEXT NOT NULL DEFAULT '[]', weight INTEGER,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS issues_project ON issues(project_id);
CREATE TABLE IF NOT EXISTS notes(
  id INTEGER PRIMARY KEY, issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, body TEXT NOT NULL,
  system INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS notes_issue ON notes(issue_id);
`);

const q = (sql) => db.prepare(sql);
const now = () => Date.now();
const ROLES = ['viewer', 'developer', 'maintainer'];
const ROLE_RANK = { viewer: 1, developer: 2, maintainer: 3, owner: 4 };
const DEFAULT_COLUMNS = [['Yapılacak', 0], ['Devam ediyor', 0], ['İncelemede', 0], ['Tamamlandı', 1]];

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e }
}

// ---------- parolalar ve oturumlar ----------
function hashPass(p) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(p, salt, 64, { N: 16384, r: 8, p: 1 });
  return 'scrypt$' + salt.toString('hex') + '$' + h.toString('hex');
}
function checkPass(p, stored) {
  const [, salt, hex] = String(stored).split('$');
  if (!salt || !hex) return false;
  const h = crypto.scryptSync(p, Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(h, Buffer.from(hex, 'hex'));
}
function newSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  q('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)').run(token, userId, now() + SESSION_DAYS * 864e5);
  return token;
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionCookie(token, maxAge) {
  return `masam_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}` + (SECURE_COOKIE ? '; Secure' : '');
}
function currentUser(req) {
  const t = cookies(req).masam_sid; if (!t) return null;
  const u = q(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1`).get(t, now());
  return u || null;
}
const pubUser = u => u && ({ id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active, color: u.color });

// Kaba giriş sınırlaması: IP başına 15 dakikada 20 hatalı deneme
const fails = new Map();
function tooMany(ip) { const f = fails.get(ip); return f && f.n >= 20 && f.t > now() - 15 * 60e3 }
function addFail(ip) { const f = fails.get(ip); if (!f || f.t < now() - 15 * 60e3) fails.set(ip, { n: 1, t: now() }); else f.n++ }

// ---------- yetkiler ----------
function projectRole(user, pid) {
  if (!user) return null;
  if (user.role === 'admin') return 'owner';
  const m = q('SELECT role FROM members WHERE project_id=? AND user_id=?').get(pid, user.id);
  return m ? m.role : null;
}
function need(user, pid, min) {
  const r = projectRole(user, pid);
  if (!r) throw httpErr(404, 'Proje bulunamadı');
  if (ROLE_RANK[r] < ROLE_RANK[min]) throw httpErr(403, 'Bu işlem için yetkiniz yok');
  return r;
}
function httpErr(status, msg) { const e = new Error(msg); e.status = status; return e }
function needAdmin(user) { if (user.role !== 'admin') throw httpErr(403, 'Yalnızca yönetici yapabilir') }

// ---------- canlı güncellemeler (SSE) ----------
const streams = new Set();
function broadcast(pid, kind) {
  const msg = `data: ${JSON.stringify({ project: pid, kind, t: now() })}\n\n`;
  for (const s of streams) {
    try {
      const u = q('SELECT * FROM users WHERE id=? AND active=1').get(s.userId);
      if (!u) { s.res.end(); streams.delete(s); continue }
      if (pid == null || projectRole(u, pid)) s.res.write(msg);
    } catch { streams.delete(s) }
  }
}
setInterval(() => { for (const s of streams) { try { s.res.write(': ping\n\n') } catch { streams.delete(s) } } }, 25e3).unref();
setInterval(() => q('DELETE FROM sessions WHERE expires<?').run(now()), 3600e3).unref();

// ---------- yardımcılar ----------
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const isDate = v => /^\d{4}-\d\d-\d\d$/.test(v || '');
function issueOut(i) { return { ...i, labels: JSON.parse(i.labels || '[]') } }
function addNote(issueId, userId, body, system = 1) {
  q('INSERT INTO notes(issue_id,user_id,body,system,created) VALUES(?,?,?,?,?)').run(issueId, userId, body, system, now());
}
function createProject(name, description) {
  return tx(() => {
    const pid = Number(q('INSERT INTO projects(name,description,created) VALUES(?,?,?)').run(name, description, now()).lastInsertRowid);
    DEFAULT_COLUMNS.forEach(([n, d], i) => q('INSERT INTO columns(project_id,name,pos,is_done) VALUES(?,?,?,?)').run(pid, n, i + 1, d));
    [['hata', '#dc2626'], ['özellik', '#2340c8'], ['acil', '#b45309']].forEach(([n, c]) => q('INSERT INTO labels(project_id,name,color) VALUES(?,?,?)').run(pid, n, c));
    return pid;
  });
}
function insertIssue(pid, user, d) {
  const col = d.column_id ? q('SELECT * FROM columns WHERE id=? AND project_id=?').get(d.column_id, pid)
    : q('SELECT * FROM columns WHERE project_id=? ORDER BY pos LIMIT 1').get(pid);
  if (!col) throw httpErr(400, 'Sütun bulunamadı');
  const iid = q('SELECT next_iid FROM projects WHERE id=?').get(pid).next_iid;
  q('UPDATE projects SET next_iid=next_iid+1 WHERE id=?').run(pid);
  const pos = (q('SELECT MIN(pos) m FROM issues WHERE column_id=?').get(col.id).m ?? 1) - 1;
  const t = d.created || now();
  const id = Number(q(`INSERT INTO issues(project_id,iid,title,description,column_id,pos,assignee_id,priority,due,labels,weight,created_by,created,updated)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(pid, iid, d.title, d.description || '', col.id, pos, d.assignee_id || null,
    d.priority ?? 2, d.due || '', JSON.stringify(d.labels || []), d.weight ?? null, user.id, t, t).lastInsertRowid);
  addNote(id, user.id, 'işi oluşturdu');
  return id;
}
function validAssignee(pid, uid) {
  if (!uid) return null;
  const u = q('SELECT * FROM users WHERE id=? AND active=1').get(uid);
  if (!u || !projectRole(u, pid)) throw httpErr(400, 'Atanan kişi bu projenin üyesi değil');
  return u.id;
}
function validLabels(pid, arr) {
  const ids = new Set(q('SELECT id FROM labels WHERE project_id=?').all(pid).map(l => l.id));
  return [...new Set((Array.isArray(arr) ? arr : []).map(Number))].filter(x => ids.has(x));
}

// ---------- API ----------
const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = []; const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '(\\d+)')) + '$');
  routes.push({ method, re, keys, handler, auth: opts.auth !== false });
};

route('GET', '/api/state', ({ user }) => ({
  setup: q('SELECT COUNT(*) n FROM users').get().n === 0, user: pubUser(user)
}), { auth: false });

route('POST', '/api/setup', ({ body, res }) => {
  if (q('SELECT COUNT(*) n FROM users').get().n) throw httpErr(400, 'Kurulum zaten yapılmış');
  const username = str(body.username, 40), name = str(body.name, 80) || username, pass = String(body.password || '');
  if (!/^[\w.@-]{2,40}$/.test(username)) throw httpErr(400, 'Kullanıcı adı en az 2 karakter olmalı; harf, rakam, . _ - @ kullanılabilir');
  if (pass.length < 8) throw httpErr(400, 'Parola en az 8 karakter olmalı');
  const id = Number(q('INSERT INTO users(username,name,pass,role,created) VALUES(?,?,?,?,?)').run(username, name, hashPass(pass), 'admin', now()).lastInsertRowid);
  const pid = createProject('İlk proje', 'Ekip panosu');
  q('INSERT INTO members(project_id,user_id,role) VALUES(?,?,?)').run(pid, id, 'maintainer');
  res.setHeader('Set-Cookie', sessionCookie(newSession(id), SESSION_DAYS * 86400));
  return { ok: true };
}, { auth: false });

route('POST', '/api/login', ({ body, res, ip }) => {
  if (tooMany(ip)) throw httpErr(429, 'Çok fazla hatalı deneme. 15 dakika sonra tekrar deneyin.');
  const u = q('SELECT * FROM users WHERE username=?').get(str(body.username, 40));
  if (!u || !u.active || !checkPass(String(body.password || ''), u.pass)) { addFail(ip); throw httpErr(401, 'Kullanıcı adı veya parola hatalı') }
  fails.delete(ip);
  res.setHeader('Set-Cookie', sessionCookie(newSession(u.id), SESSION_DAYS * 86400));
  return { user: pubUser(u) };
}, { auth: false });

route('POST', '/api/logout', ({ req, res }) => {
  const t = cookies(req).masam_sid; if (t) q('DELETE FROM sessions WHERE token=?').run(t);
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  return { ok: true };
}, { auth: false });

route('PUT', '/api/me', ({ user, body }) => {
  const name = str(body.name, 80) || user.name, color = Math.max(0, Math.min(7, +body.color || 0));
  q('UPDATE users SET name=?, color=? WHERE id=?').run(name, color, user.id);
  return { user: pubUser(q('SELECT * FROM users WHERE id=?').get(user.id)) };
});
route('POST', '/api/me/password', ({ user, body, req }) => {
  if (!checkPass(String(body.old || ''), user.pass)) throw httpErr(400, 'Mevcut parola hatalı');
  if (String(body.new || '').length < 8) throw httpErr(400, 'Yeni parola en az 8 karakter olmalı');
  q('UPDATE users SET pass=? WHERE id=?').run(hashPass(String(body.new)), user.id);
  q('DELETE FROM sessions WHERE user_id=? AND token<>?').run(user.id, cookies(req).masam_sid);
  return { ok: true };
});

// Kullanıcılar (yönetici)
route('GET', '/api/users', ({ user }) => {
  needAdmin(user);
  const users = q('SELECT * FROM users ORDER BY active DESC, name').all().map(pubUser);
  const ms = q('SELECT m.user_id, m.role, p.id, p.name FROM members m JOIN projects p ON p.id=m.project_id WHERE p.archived=0').all();
  for (const u of users) u.projects = ms.filter(m => m.user_id === u.id).map(m => ({ id: m.id, name: m.name, role: m.role }));
  return { users };
});
route('POST', '/api/users', ({ user, body }) => {
  needAdmin(user);
  const username = str(body.username, 40), name = str(body.name, 80) || username, pass = String(body.password || '');
  if (!/^[\w.@-]{2,40}$/.test(username)) throw httpErr(400, 'Kullanıcı adı en az 2 karakter olmalı; harf, rakam, . _ - @ kullanılabilir');
  if (pass.length < 8) throw httpErr(400, 'Parola en az 8 karakter olmalı');
  if (q('SELECT 1 FROM users WHERE username=?').get(username)) throw httpErr(400, 'Bu kullanıcı adı zaten var');
  const role = body.role === 'admin' ? 'admin' : 'member';
  const cnt = q('SELECT COUNT(*) n FROM users').get().n;
  const id = Number(q('INSERT INTO users(username,name,pass,role,color,created) VALUES(?,?,?,?,?,?)').run(username, name, hashPass(pass), role, cnt % 8, now()).lastInsertRowid);
  for (const p of Array.isArray(body.projects) ? body.projects : []) {
    if (q('SELECT 1 FROM projects WHERE id=?').get(+p.id) && ROLES.includes(p.role))
      q('INSERT OR REPLACE INTO members(project_id,user_id,role) VALUES(?,?,?)').run(+p.id, id, p.role);
  }
  broadcast(null, 'users');
  return { id };
});
route('PUT', '/api/users/:id', ({ user, body, params }) => {
  needAdmin(user);
  const u = q('SELECT * FROM users WHERE id=?').get(params.id); if (!u) throw httpErr(404, 'Kullanıcı yok');
  const role = body.role ? (body.role === 'admin' ? 'admin' : 'member') : u.role;
  const active = body.active === undefined ? u.active : (body.active ? 1 : 0);
  if (u.id === user.id && (role !== 'admin' || !active)) throw httpErr(400, 'Kendi yönetici yetkinizi kaldıramazsınız');
  q('UPDATE users SET name=?, role=?, active=? WHERE id=?').run(str(body.name, 80) || u.name, role, active, u.id);
  if (body.password) {
    if (String(body.password).length < 8) throw httpErr(400, 'Parola en az 8 karakter olmalı');
    q('UPDATE users SET pass=? WHERE id=?').run(hashPass(String(body.password)), u.id);
    q('DELETE FROM sessions WHERE user_id=?').run(u.id);
  }
  if (!active) q('DELETE FROM sessions WHERE user_id=?').run(u.id);
  broadcast(null, 'users');
  return { ok: true };
});

// Projeler
route('GET', '/api/projects', ({ user }) => {
  const rows = user.role === 'admin'
    ? q(`SELECT p.*, 'owner' my_role FROM projects p ORDER BY p.archived, p.name`).all()
    : q(`SELECT p.*, m.role my_role FROM projects p JOIN members m ON m.project_id=p.id AND m.user_id=? ORDER BY p.archived, p.name`).all(user.id);
  const counts = q(`SELECT i.project_id pid, SUM(c.is_done=0) open, SUM(i.assignee_id=?) mine FROM issues i JOIN columns c ON c.id=i.column_id GROUP BY i.project_id`).all(user.id);
  return { projects: rows.map(p => ({ ...p, open: counts.find(c => c.pid === p.id)?.open || 0, mine: counts.find(c => c.pid === p.id)?.mine || 0 })) };
});
route('POST', '/api/projects', ({ user, body }) => {
  needAdmin(user);
  const name = str(body.name, 80); if (!name) throw httpErr(400, 'Proje adı gerekli');
  const id = createProject(name, str(body.description, 500));
  broadcast(null, 'projects');
  return { id };
});
route('PUT', '/api/projects/:id', ({ user, body, params }) => {
  need(user, params.id, 'maintainer');
  const p = q('SELECT * FROM projects WHERE id=?').get(params.id);
  const archived = body.archived === undefined ? p.archived : (user.role === 'admin' ? (body.archived ? 1 : 0) : p.archived);
  q('UPDATE projects SET name=?, description=?, archived=? WHERE id=?').run(str(body.name, 80) || p.name, body.description === undefined ? p.description : str(body.description, 500), archived, p.id);
  broadcast(p.id, 'project');
  return { ok: true };
});
route('DELETE', '/api/projects/:id', ({ user, params }) => {
  needAdmin(user);
  const p = q('SELECT * FROM projects WHERE id=?').get(params.id); if (!p) throw httpErr(404, 'Proje yok');
  if (!p.archived) throw httpErr(400, 'Önce projeyi arşivleyin; yalnızca arşivlenmiş proje silinebilir');
  tx(() => { q('DELETE FROM issues WHERE project_id=?').run(p.id); q('DELETE FROM projects WHERE id=?').run(p.id) });
  broadcast(null, 'projects');
  return { ok: true };
});

// Proje üyeleri (yalnızca yönetici değiştirir)
route('PUT', '/api/projects/:pid/members/:uid', ({ user, body, params }) => {
  needAdmin(user);
  if (!ROLES.includes(body.role)) throw httpErr(400, 'Geçersiz rol');
  if (!q('SELECT 1 FROM projects WHERE id=?').get(params.pid) || !q('SELECT 1 FROM users WHERE id=?').get(params.uid)) throw httpErr(404, 'Bulunamadı');
  q('INSERT OR REPLACE INTO members(project_id,user_id,role) VALUES(?,?,?)').run(params.pid, params.uid, body.role);
  broadcast(+params.pid, 'members'); broadcast(null, 'projects');
  return { ok: true };
});
route('DELETE', '/api/projects/:pid/members/:uid', ({ user, params }) => {
  needAdmin(user);
  q('DELETE FROM members WHERE project_id=? AND user_id=?').run(params.pid, params.uid);
  q('UPDATE issues SET assignee_id=NULL WHERE project_id=? AND assignee_id=? AND (SELECT role FROM users WHERE id=?)<>\'admin\'').run(params.pid, params.uid, params.uid);
  broadcast(+params.pid, 'members'); broadcast(null, 'projects');
  return { ok: true };
});

// Pano
route('GET', '/api/projects/:id/board', ({ user, params }) => {
  const role = need(user, params.id, 'viewer');
  const pid = +params.id;
  return {
    project: q('SELECT * FROM projects WHERE id=?').get(pid), role,
    columns: q('SELECT * FROM columns WHERE project_id=? ORDER BY pos').all(pid),
    labels: q('SELECT * FROM labels WHERE project_id=? ORDER BY name').all(pid),
    issues: q(`SELECT i.*, (SELECT COUNT(*) FROM notes n WHERE n.issue_id=i.id AND n.system=0) comments FROM issues i WHERE project_id=? ORDER BY pos`).all(pid).map(issueOut),
    members: q(`SELECT u.id,u.username,u.name,u.color,u.role user_role, COALESCE(m.role, CASE WHEN u.role='admin' THEN 'owner' END) role
      FROM users u LEFT JOIN members m ON m.user_id=u.id AND m.project_id=? WHERE u.active=1 AND (m.user_id IS NOT NULL OR u.role='admin') ORDER BY u.name`).all(pid),
  };
});

// Sütunlar
route('POST', '/api/projects/:id/columns', ({ user, body, params }) => {
  need(user, params.id, 'maintainer');
  const name = str(body.name, 60); if (!name) throw httpErr(400, 'Sütun adı gerekli');
  const pos = (q('SELECT MAX(pos) m FROM columns WHERE project_id=?').get(params.id).m || 0) + 1;
  q('INSERT INTO columns(project_id,name,pos,is_done,wip) VALUES(?,?,?,?,?)').run(params.id, name, pos, body.is_done ? 1 : 0, Math.max(0, +body.wip || 0));
  broadcast(+params.id, 'board'); return { ok: true };
});
route('PUT', '/api/columns/:id', ({ user, body, params }) => {
  const c = q('SELECT * FROM columns WHERE id=?').get(params.id); if (!c) throw httpErr(404, 'Sütun yok');
  need(user, c.project_id, 'maintainer');
  q('UPDATE columns SET name=?, pos=?, is_done=?, wip=? WHERE id=?').run(str(body.name, 60) || c.name, Number.isFinite(+body.pos) && body.pos !== undefined ? +body.pos : c.pos,
    body.is_done === undefined ? c.is_done : (body.is_done ? 1 : 0), body.wip === undefined ? c.wip : Math.max(0, +body.wip || 0), c.id);
  broadcast(c.project_id, 'board'); return { ok: true };
});
route('DELETE', '/api/columns/:id', ({ user, params }) => {
  const c = q('SELECT * FROM columns WHERE id=?').get(params.id); if (!c) throw httpErr(404, 'Sütun yok');
  need(user, c.project_id, 'maintainer');
  if (q('SELECT COUNT(*) n FROM issues WHERE column_id=?').get(c.id).n) throw httpErr(400, 'Sütunda iş var; önce işleri başka sütuna taşıyın');
  if (q('SELECT COUNT(*) n FROM columns WHERE project_id=?').get(c.project_id).n <= 1) throw httpErr(400, 'Son sütun silinemez');
  q('DELETE FROM columns WHERE id=?').run(c.id);
  broadcast(c.project_id, 'board'); return { ok: true };
});

// Etiketler
route('POST', '/api/projects/:id/labels', ({ user, body, params }) => {
  need(user, params.id, 'maintainer');
  const name = str(body.name, 40); if (!name) throw httpErr(400, 'Etiket adı gerekli');
  const color = /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : '#6b7280';
  const id = Number(q('INSERT INTO labels(project_id,name,color) VALUES(?,?,?)').run(params.id, name, color).lastInsertRowid);
  broadcast(+params.id, 'board'); return { id };
});
route('PUT', '/api/labels/:id', ({ user, body, params }) => {
  const l = q('SELECT * FROM labels WHERE id=?').get(params.id); if (!l) throw httpErr(404, 'Etiket yok');
  need(user, l.project_id, 'maintainer');
  q('UPDATE labels SET name=?, color=? WHERE id=?').run(str(body.name, 40) || l.name, /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : l.color, l.id);
  broadcast(l.project_id, 'board'); return { ok: true };
});
route('DELETE', '/api/labels/:id', ({ user, params }) => {
  const l = q('SELECT * FROM labels WHERE id=?').get(params.id); if (!l) throw httpErr(404, 'Etiket yok');
  need(user, l.project_id, 'maintainer');
  tx(() => {
    for (const i of q('SELECT id, labels FROM issues WHERE project_id=?').all(l.project_id)) {
      const arr = JSON.parse(i.labels); if (arr.includes(l.id)) q('UPDATE issues SET labels=? WHERE id=?').run(JSON.stringify(arr.filter(x => x !== l.id)), i.id);
    }
    q('DELETE FROM labels WHERE id=?').run(l.id);
  });
  broadcast(l.project_id, 'board'); return { ok: true };
});

// İşler
route('POST', '/api/projects/:id/issues', ({ user, body, params }) => {
  const pid = +params.id; need(user, pid, 'developer');
  const title = str(body.title, 300); if (!title) throw httpErr(400, 'Başlık gerekli');
  const id = tx(() => insertIssue(pid, user, {
    title, description: str(body.description, 20000), column_id: +body.column_id || null,
    assignee_id: validAssignee(pid, +body.assignee_id || null), priority: [0, 1, 2].includes(+body.priority) ? +body.priority : 2,
    due: isDate(body.due) ? body.due : '', labels: validLabels(pid, body.labels), weight: Number.isInteger(+body.weight) && body.weight !== '' && body.weight != null ? +body.weight : null,
  }));
  broadcast(pid, 'board');
  return { issue: issueOut(q('SELECT * FROM issues WHERE id=?').get(id)) };
});
route('GET', '/api/issues/:id', ({ user, params }) => {
  const i = q('SELECT * FROM issues WHERE id=?').get(params.id); if (!i) throw httpErr(404, 'İş bulunamadı');
  const role = need(user, i.project_id, 'viewer');
  const notes = q(`SELECT n.*, u.name user_name, u.color user_color FROM notes n LEFT JOIN users u ON u.id=n.user_id WHERE issue_id=? ORDER BY n.created, n.id`).all(i.id);
  return { issue: issueOut(i), notes, role };
});
route('PUT', '/api/issues/:id', ({ user, body, params }) => {
  const i = q('SELECT * FROM issues WHERE id=?').get(params.id); if (!i) throw httpErr(404, 'İş bulunamadı');
  const pid = i.project_id; need(user, pid, 'developer');
  if (body.updated && +body.updated < i.updated && body.title !== undefined) {
    // başka biri bu arada düzenlediyse bildir (taşıma işlemleri bu denetime takılmaz)
    if (!body.force) throw httpErr(409, 'Bu iş siz düzenlerken başka biri tarafından değiştirildi. Sayfayı yenileyip tekrar deneyin.');
  }
  const cols = q('SELECT * FROM columns WHERE project_id=?').all(pid);
  const users = q('SELECT id,name FROM users').all();
  const uname = id => users.find(u => u.id === id)?.name || '?';
  const next = { ...i };
  const log = [];
  if (body.title !== undefined) { const t = str(body.title, 300); if (!t) throw httpErr(400, 'Başlık gerekli'); if (t !== i.title) { next.title = t; log.push('başlığı değiştirdi') } }
  if (body.description !== undefined) { const d = str(body.description, 20000); if (d !== i.description) { next.description = d; log.push('açıklamayı güncelledi') } }
  if (body.column_id !== undefined) {
    const c = cols.find(c => c.id === +body.column_id); if (!c) throw httpErr(400, 'Sütun bulunamadı');
    if (c.id !== i.column_id) { next.column_id = c.id; log.push(`işi “${c.name}” sütununa taşıdı`) }
  }
  if (body.pos !== undefined && Number.isFinite(+body.pos)) next.pos = +body.pos;
  if (body.assignee_id !== undefined) {
    const a = validAssignee(pid, +body.assignee_id || null);
    if (a !== i.assignee_id) { next.assignee_id = a; log.push(a ? `${uname(a)} kişisine atadı` : 'atamayı kaldırdı') }
  }
  if (body.priority !== undefined && [0, 1, 2].includes(+body.priority) && +body.priority !== i.priority) { next.priority = +body.priority; log.push('önceliği değiştirdi') }
  if (body.due !== undefined) { const d = isDate(body.due) ? body.due : ''; if (d !== i.due) { next.due = d; log.push(d ? `bitiş tarihini ${d.split('-').reverse().join('.')} yaptı` : 'bitiş tarihini kaldırdı') } }
  if (body.labels !== undefined) { const l = JSON.stringify(validLabels(pid, body.labels)); if (l !== i.labels) { next.labels = l; log.push('etiketleri güncelledi') } }
  if (body.weight !== undefined) { const w = body.weight === '' || body.weight == null ? null : (Number.isInteger(+body.weight) ? +body.weight : i.weight); if (w !== i.weight) { next.weight = w; log.push('ağırlığı değiştirdi') } }
  next.updated = now();
  tx(() => {
    q(`UPDATE issues SET title=?,description=?,column_id=?,pos=?,assignee_id=?,priority=?,due=?,labels=?,weight=?,updated=? WHERE id=?`)
      .run(next.title, next.description, next.column_id, next.pos, next.assignee_id, next.priority, next.due, next.labels, next.weight, next.updated, i.id);
    for (const l of log) addNote(i.id, user.id, l);
  });
  broadcast(pid, 'board');
  return { issue: issueOut(q('SELECT * FROM issues WHERE id=?').get(i.id)) };
});
route('DELETE', '/api/issues/:id', ({ user, params }) => {
  const i = q('SELECT * FROM issues WHERE id=?').get(params.id); if (!i) throw httpErr(404, 'İş bulunamadı');
  const role = need(user, i.project_id, 'developer');
  if (ROLE_RANK[role] < ROLE_RANK.maintainer && i.created_by !== user.id) throw httpErr(403, 'Yalnızca işi açan kişi veya proje sorumlusu silebilir');
  q('DELETE FROM issues WHERE id=?').run(i.id);
  broadcast(i.project_id, 'board'); return { ok: true };
});
route('POST', '/api/issues/:id/comments', ({ user, body, params }) => {
  const i = q('SELECT * FROM issues WHERE id=?').get(params.id); if (!i) throw httpErr(404, 'İş bulunamadı');
  need(user, i.project_id, 'developer');
  const b = str(body.body, 10000); if (!b) throw httpErr(400, 'Yorum boş olamaz');
  addNote(i.id, user.id, b, 0);
  q('UPDATE issues SET updated=? WHERE id=?').run(now(), i.id);
  broadcast(i.project_id, 'board'); return { ok: true };
});
route('DELETE', '/api/comments/:id', ({ user, params }) => {
  const n = q('SELECT n.*, i.project_id FROM notes n JOIN issues i ON i.id=n.issue_id WHERE n.id=? AND n.system=0').get(params.id);
  if (!n) throw httpErr(404, 'Yorum yok');
  const role = need(user, n.project_id, 'developer');
  if (n.user_id !== user.id && ROLE_RANK[role] < ROLE_RANK.maintainer) throw httpErr(403, 'Yalnızca kendi yorumunuzu silebilirsiniz');
  q('DELETE FROM notes WHERE id=?').run(n.id);
  broadcast(n.project_id, 'board'); return { ok: true };
});

// Bana atananlar (tüm projeler)
route('GET', '/api/my-issues', ({ user }) => {
  const rows = q(`SELECT i.*, c.name column_name, c.is_done, p.name project_name FROM issues i JOIN columns c ON c.id=i.column_id
    JOIN projects p ON p.id=i.project_id WHERE i.assignee_id=? AND p.archived=0 ORDER BY c.is_done, CASE WHEN i.due='' THEN 1 ELSE 0 END, i.due, i.priority`).all(user.id);
  return { issues: rows.filter(r => projectRole(user, r.project_id)).map(issueOut) };
});

// Masam (kişisel uygulama) verisini içe aktarma
route('POST', '/api/projects/:id/import', ({ user, body, params }) => {
  needAdmin(user);
  const pid = +params.id; need(user, pid, 'maintainer');
  const items = Array.isArray(body) ? body : Array.isArray(body.items) ? body.items : null;
  if (!items) throw httpErr(400, 'Beklenen biçim: Masam’dan dışa aktarılmış JSON listesi');
  const memberNames = new Map(items.filter(x => x && x.kind === 'member').map(m => [String(m.id), String(m.title || '')]));
  const users = q('SELECT * FROM users WHERE active=1').all();
  const findUser = name => users.find(u => u.name.toLocaleLowerCase('tr') === name.toLocaleLowerCase('tr') || u.username.toLocaleLowerCase('tr') === name.toLocaleLowerCase('tr'));
  const cols = q('SELECT * FROM columns WHERE project_id=? ORDER BY pos').all(pid);
  const colFor = st => {
    const byName = { todo: 'Yapılacak', doing: 'Devam ediyor', review: 'İncelemede', done: 'Tamamlandı' }[st];
    return cols.find(c => c.name === byName) || (st === 'done' ? cols.find(c => c.is_done) : null) || cols[0];
  };
  const labels = q('SELECT * FROM labels WHERE project_id=?').all(pid);
  const labelFor = name => {
    if (!name) return null;
    let l = labels.find(x => x.name.toLocaleLowerCase('tr') === name.toLocaleLowerCase('tr'));
    if (!l) { l = { id: Number(q('INSERT INTO labels(project_id,name,color) VALUES(?,?,?)').run(pid, name, '#6b7280').lastInsertRowid), name }; labels.push(l) }
    return l.id;
  };
  let n = 0, unmatched = new Set();
  tx(() => {
    for (const x of items) {
      if (!x || (x.kind && x.kind !== 'task') || !String(x.title || '').trim()) continue;
      const who = memberNames.get(String(x.who || '')) || '';
      let assignee = null;
      if (who) { const u = findUser(who); if (u && projectRole(u, pid)) assignee = u.id; else unmatched.add(who) }
      const st = ['todo', 'doing', 'review', 'done'].includes(x.st) ? x.st : (x.done ? 'done' : 'todo');
      const lab = labelFor(String(x.tag || '').replace(/^#/, '').trim().slice(0, 40));
      const desc = String(x.body || '') + (who && !assignee ? `\n\n(Masam’da atanan: ${who})` : '');
      insertIssue(pid, user, {
        title: String(x.title).slice(0, 300), description: desc.trim(), column_id: colFor(st).id, assignee_id: assignee,
        priority: [0, 1, 2].includes(+x.pri) ? +x.pri : 2, due: isDate(x.due) ? x.due : '', labels: lab ? [lab] : [],
        created: +x.created || undefined,
      });
      n++;
    }
  });
  broadcast(pid, 'board');
  return { imported: n, unmatched: [...unmatched] };
});

// Yedek: tüm veritabanının JSON dökümü (yönetici)
route('GET', '/api/backup', ({ user, res }) => {
  needAdmin(user);
  const out = {};
  for (const t of ['users', 'projects', 'members', 'columns', 'labels', 'issues', 'notes']) out[t] = q(`SELECT * FROM ${t}`).all();
  out.users.forEach(u => delete u.pass);
  res.setHeader('Content-Disposition', `attachment; filename="masam-ekip-yedek-${new Date().toISOString().slice(0, 10)}.json"`);
  return out;
});

route('GET', '/api/events', ({ user, req, res }) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const s = { userId: user.id, res }; streams.add(s);
  req.on('close', () => streams.delete(s));
  return undefined;
});

// ---------- HTTP sunucusu ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};

function serveStatic(req, res, pathname) {
  let file = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) { res.writeHead(403); return res.end() }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, 'index.html');
  res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 5e6) { reject(httpErr(413, 'İstek çok büyük')); req.destroy() } else chunks.push(c) });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) } catch { reject(httpErr(400, 'Geçersiz JSON')) } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, decodeURIComponent(url.pathname));
  const send = (status, obj) => { if (res.headersSent) return; res.writeHead(status, { ...SEC_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)) };
  try {
    const r = routes.find(r => r.method === req.method && r.re.test(url.pathname));
    if (!r) throw httpErr(404, 'Bulunamadı');
    // CSRF koruması: değiştiren istekler JSON ve özel başlık taşımalı
    if (req.method !== 'GET' && req.headers['x-masam'] !== '1') throw httpErr(403, 'Geçersiz istek');
    const user = currentUser(req);
    if (r.auth && !user) throw httpErr(401, 'Oturum açmanız gerekiyor');
    const m = url.pathname.match(r.re); const params = {}; r.keys.forEach((k, i) => params[k] = +m[i + 1]);
    const body = req.method === 'GET' ? {} : await readBody(req);
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    const out = r.handler({ req, res, user, body, params, ip, query: url.searchParams });
    if (out !== undefined) send(200, out);
  } catch (e) {
    if (!e.status) console.error(e);
    send(e.status || 500, { error: e.status ? e.message : 'Sunucu hatası' });
  }
});
server.listen(PORT, HOST, () => console.log(`Masam Ekip çalışıyor: http://localhost:${PORT}  (veri: ${DATA_DIR})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(); db.close(); process.exit(0) });
