// Qubix server: auth, chat, grup/saluran, media, story, bot API, toko tema, terjemahan UI (Groq).
const express = require("express"), crypto = require("crypto");
const { Pool } = require("pg");

const SECRET = process.env.SECRET || "ganti-rahasia-ini";
const DB = process.env.DATABASE_URL;
const pool = new Pool({ max: 3, connectionString: DB, ssl: DB && !/localhost|127\.0\.0\.1/.test(DB) ? { rejectUnauthorized: false } : false });
const q = (s, p) => pool.query(s, p).then((r) => r.rows);
const app = express();
let ready; const initOnce = () => ready || (ready = init());
app.use((req, res, next) => initOnce().then(() => next()).catch((e) => { ready = null; res.status(500).json({ error: "Database: " + e.message }); }));
const isOnline = (t) => !!t && Date.now() - new Date(t).getTime() < 25000;
const push = () => {};
const wrap = (f) => (req, res) => f(req, res).catch((e) => { console.error(e); res.status(500).json({ error: String(e.message || e) }); });

// ---------- skema ----------
async function init() {
  await q(`create table if not exists users(id serial primary key, username text unique not null, name text not null, pass text, salt text, country text default '', lang text default 'id', bio text default '', photo text, is_bot boolean default false, owner_id int, bot_token text unique, last_seen timestamptz default now())`);
  await q(`create table if not exists chats(id serial primary key, type text not null, title text, username text unique, photo text, owner_id int, pair text unique)`);
  await q(`create table if not exists members(chat_id int, user_id int, primary key(chat_id,user_id))`);
  await q(`create table if not exists messages(id bigserial primary key, chat_id int, sender_id int, text text default '', media text, mtype text, reply_to bigint, created_at timestamptz default now())`);
  await q(`create table if not exists receipts(chat_id int, user_id int, dlv bigint default 0, rd bigint default 0, primary key(chat_id,user_id))`);
  await q(`create table if not exists media(id text primary key, mime text, data bytea, owner int)`);
  await q(`create table if not exists stories(id serial primary key, user_id int, media text, mtype text, caption text default '', created_at timestamptz default now())`);
  await q(`create table if not exists blocks(user_id int, blocked_id int, primary key(user_id,blocked_id))`);
  await q(`create table if not exists themes(id serial primary key, name text, json text, owner int, created_at timestamptz default now())`);
  await q(`create table if not exists i18n(k text primary key, json text)`);
  await q(`create table if not exists updates(id bigserial primary key, bot_id int, payload text)`);
  await q(`alter table messages add column if not exists extra text`);
  await q(`alter table users add column if not exists cmds text`);
  await q(`create index if not exists messages_chat_id on messages(chat_id,id)`);
  await q(`create index if not exists members_user on members(user_id)`);
  await q(`create table if not exists stickers(id serial primary key, owner_id int, name text default '', media text, kind text, audio text, created_at timestamptz default now())`);
}

// ---------- auth ----------
const b64 = (s) => Buffer.from(s).toString("base64url");
const sign = (s) => crypto.createHmac("sha256", SECRET).update(s).digest("base64url");
const mkToken = (id) => { const p = b64(JSON.stringify({ u: id, e: Date.now() + 90 * 864e5 })); return p + "." + sign(p); };
function readToken(t) {
  try { const [p, s] = String(t).split("."); if (!p || sign(p) !== s) return 0; const o = JSON.parse(Buffer.from(p, "base64url").toString()); return o.e > Date.now() ? o.u : 0; } catch (e) { return 0; }
}
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString("hex");
const lastTouch = new Map();
async function touch(uid) {
  const now = Date.now();
  if (now - (lastTouch.get(uid) || 0) < 4000) return;
  lastTouch.set(uid, now);
  await q("update users set last_seen=now() where id=$1", [uid]);
  await markDelivered(uid);
}
const auth = async (req, res, next) => {
  const h = req.headers.authorization || "";
  const uid = readToken(h.replace(/^Bearer /, ""));
  if (!uid) return res.status(401).json({ error: "Sesi habis, masuk lagi" });
  req.uid = uid;
  try { await touch(uid); } catch (e) { console.error(e); }
  next();
};
app.get("/api/ping", auth, (req, res) => res.json({ ok: true }));
const pub = (u) => ({ id: u.id, username: u.username, name: u.name, bio: u.bio, photo: u.photo, country: u.country, lang: u.lang, is_bot: u.is_bot });

app.use(express.json({ limit: "1mb" }));
app.get("/", (req, res) => res.send("Qubix server OK"));

app.post("/api/register", wrap(async (req, res) => {
  const { name, username, password, country } = req.body || {};
  if (!/^[a-z0-9_]{4,20}$/i.test(username || "")) return res.status(400).json({ error: "Username 4-20 huruf/angka/_" });
  if ((password || "").length < 6) return res.status(400).json({ error: "Password minimal 6 karakter" });
  if (!(name || "").trim()) return res.status(400).json({ error: "Nama wajib diisi" });
  const salt = crypto.randomBytes(8).toString("hex");
  try {
    const [u] = await q("insert into users(username,name,pass,salt,country) values($1,$2,$3,$4,$5) returning *", [username.toLowerCase(), name.trim(), hash(password, salt), salt, country || ""]);
    res.json({ token: mkToken(u.id), user: pub(u) });
  } catch (e) { res.status(409).json({ error: "Username sudah dipakai" }); }
}));
app.post("/api/login", wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const [u] = await q("select * from users where username=$1 and is_bot=false", [String(username || "").toLowerCase()]);
  if (!u || hash(password || "", u.salt) !== u.pass) return res.status(401).json({ error: "Username atau password salah" });
  res.json({ token: mkToken(u.id), user: pub(u) });
}));
app.get("/api/me", auth, wrap(async (req, res) => { const [u] = await q("select * from users where id=$1", [req.uid]); res.json(pub(u)); }));
app.post("/api/me", auth, wrap(async (req, res) => {
  const b = req.body || {};
  await q("update users set name=coalesce($2,name), bio=coalesce($3,bio), country=coalesce($4,country), lang=coalesce($5,lang), photo=coalesce($6,photo) where id=$1", [req.uid, b.name || null, b.bio ?? null, b.country || null, b.lang || null, b.photo || null]);
  const [u] = await q("select * from users where id=$1", [req.uid]); res.json(pub(u));
}));
app.get("/api/users", auth, wrap(async (req, res) => {
  const s = "%" + String(req.query.q || "").replace(/[%_]/g, "") + "%";
  res.json((await q("select * from users where (username ilike $1 or name ilike $1) and id<>$2 order by is_bot, name limit 25", [s, req.uid])).map(pub));
}));

// ---------- media ----------
app.post("/api/media", auth, express.raw({ type: () => true, limit: "4mb" }), wrap(async (req, res) => {
  const id = crypto.randomBytes(12).toString("hex");
  await q("insert into media(id,mime,data,owner) values($1,$2,$3,$4)", [id, req.headers["content-type"] || "application/octet-stream", req.body, req.uid]);
  res.json({ id });
}));
app.get("/api/media/:id", wrap(async (req, res) => {
  const [m] = await q("select mime,data from media where id=$1", [req.params.id]);
  if (!m) return res.sendStatus(404);
  const buf = m.data, range = req.headers.range;
  res.set("Content-Type", m.mime); res.set("Accept-Ranges", "bytes"); res.set("Cache-Control", "public, max-age=31536000");
  if (range) {
    const [a, b] = range.replace("bytes=", "").split("-"); const s = parseInt(a) || 0, e = b ? parseInt(b) : buf.length - 1;
    res.status(206).set("Content-Range", `bytes ${s}-${e}/${buf.length}`).set("Content-Length", e - s + 1).end(buf.subarray(s, e + 1));
  } else res.set("Content-Length", buf.length).end(buf);
}));

// ---------- chat ----------
async function isMember(chat, uid) { return (await q("select 1 from members where chat_id=$1 and user_id=$2", [chat, uid])).length > 0; }
async function stateInfo(chat, me) {
  const [r] = await q("select coalesce(min(coalesce(rc.dlv,0)),0) d, coalesce(min(coalesce(rc.rd,0)),0) r from members mb left join receipts rc on rc.chat_id=mb.chat_id and rc.user_id=mb.user_id where mb.chat_id=$1 and mb.user_id<>$2", [chat, me]);
  return { d: Number(r.d), r: Number(r.r) };
}
async function pushState() {}
async function chatView(c, me) {
  const o = { id: c.id, type: c.type, title: c.title, username: c.username, photo: c.photo, owner_id: c.owner_id };
  if (c.type === "private") {
    const [p] = await q("select u.* from members m join users u on u.id=m.user_id where m.chat_id=$1 and m.user_id<>$2", [c.id, me]);
    if (p) { o.peer = { ...pub(p), online: isOnline(p.last_seen), last_seen: p.last_seen }; o.title = p.name; o.photo = p.photo; }
  }
  return o;
}
app.get("/api/chats", auth, wrap(async (req, res) => {
  const rows = await q(`select c.*,
    (select row_to_json(m) from (select id,sender_id,text,mtype,created_at from messages where chat_id=c.id order by id desc limit 1) m) as last,
    (select count(*) from messages x where x.chat_id=c.id and x.sender_id<>$1 and x.id>coalesce((select rd from receipts r where r.chat_id=c.id and r.user_id=$1),0)) as unread,
    (select row_to_json(p) from (select u.id,u.username,u.name,u.photo,u.bio,u.is_bot,u.last_seen from members m2 join users u on u.id=m2.user_id where m2.chat_id=c.id and m2.user_id<>$1 limit 1) p) as peer
    from chats c join members mb on mb.chat_id=c.id where mb.user_id=$1`, [req.uid]);
  const out = rows.map((c) => {
    const o = { id: c.id, type: c.type, title: c.title, username: c.username, photo: c.photo, owner_id: c.owner_id, last: c.last, unread: Number(c.unread) };
    if (c.type === "private" && c.peer) { o.peer = { ...c.peer, online: isOnline(c.peer.last_seen) }; o.title = c.peer.name; o.photo = c.peer.photo; }
    return o;
  });
  out.sort((x, y) => (y.last ? new Date(y.last.created_at) : 0) - (x.last ? new Date(x.last.created_at) : 0));
  res.json(out);
}));
app.post("/api/chats/private", auth, wrap(async (req, res) => {
  const [u] = await q("select * from users where username=$1", [String(req.body.username || "").toLowerCase()]);
  if (!u) return res.status(404).json({ error: "Pengguna tidak ditemukan" });
  const pair = [req.uid, u.id].sort((a, b) => a - b).join(":");
  let [c] = await q("select * from chats where pair=$1", [pair]);
  if (!c) {
    [c] = await q("insert into chats(type,pair) values('private',$1) returning *", [pair]);
    await q("insert into members(chat_id,user_id) values($1,$2),($1,$3) on conflict do nothing", [c.id, req.uid, u.id]);
  }
  res.json(await chatView(c, req.uid));
}));
app.post("/api/chats", auth, wrap(async (req, res) => {
  const { type, title, members } = req.body || {};
  if (!["group", "channel"].includes(type) || !(title || "").trim()) return res.status(400).json({ error: "Judul wajib diisi" });
  const uname = type === "channel" ? "ch_" + crypto.randomBytes(3).toString("hex") : null;
  const [c] = await q("insert into chats(type,title,username,owner_id) values($1,$2,$3,$4) returning *", [type, title.trim(), uname, req.uid]);
  const ids = new Set([req.uid]);
  for (const n of members || []) { const [u] = await q("select id from users where username=$1", [String(n).trim().toLowerCase().replace(/^@/, "")]); if (u) ids.add(u.id); }
  for (const id of ids) await q("insert into members(chat_id,user_id) values($1,$2) on conflict do nothing", [c.id, id]);
  res.json(await chatView(c, req.uid));
}));
app.post("/api/join", auth, wrap(async (req, res) => {
  const [c] = await q("select * from chats where username=$1", [String(req.body.username || "").toLowerCase().replace(/^@/, "")]);
  if (!c) return res.status(404).json({ error: "Tidak ditemukan" });
  await q("insert into members(chat_id,user_id) values($1,$2) on conflict do nothing", [c.id, req.uid]);
  res.json(await chatView(c, req.uid));
}));

app.get("/api/messages", auth, wrap(async (req, res) => {
  const chat = Number(req.query.chat_id);
  if (!(await isMember(chat, req.uid))) return res.sendStatus(403);
  const rows = await q("select t.*, u.name as sender_name from (select * from messages where chat_id=$1 order by id desc limit 120) t join users u on u.id=t.sender_id order by t.id", [chat]);
  const [pr] = await q("select u.last_seen from members m join users u on u.id=m.user_id join chats c on c.id=m.chat_id where m.chat_id=$1 and m.user_id<>$2 and c.type='private'", [chat, req.uid]);
  res.json({ messages: rows.map((m) => ({ ...m, id: Number(m.id), reply_to: m.reply_to ? Number(m.reply_to) : null })), ...(await stateInfo(chat, req.uid)), ...(pr ? { online: isOnline(pr.last_seen), last_seen: pr.last_seen } : {}) });
}));

async function deliver(chat, m, senderId) {
  const mem = await q(`select u.id,u.is_bot,u.name,u.username,u.cmds, c.type as ctype,
    exists(select 1 from blocks b where b.user_id=u.id and b.blocked_id=$2) as blocked
    from members mb join users u on u.id=mb.user_id join chats c on c.id=mb.chat_id where mb.chat_id=$1 and mb.user_id<>$2`, [chat, senderId]);
  for (const t of mem) {
    if (t.blocked || !t.is_bot) continue; // pengguna biasa: "terkirim" saat aplikasinya aktif (poll)
    const [s] = await q("select id,username,name from users where id=$1", [senderId]);
    await q("insert into updates(bot_id,payload) values($1,$2)", [t.id, JSON.stringify({ message: { message_id: Number(m.id), chat: { id: chat, type: t.ctype }, from: { id: s.id, first_name: s.name, username: s.username }, text: m.text, date: Math.floor(Date.now() / 1000) } })]);
    await q("insert into receipts(chat_id,user_id,dlv) values($1,$2,$3) on conflict(chat_id,user_id) do update set dlv=greatest(receipts.dlv,$3)", [chat, t.id, m.id]);
    // balasan otomatis bot (perintah bawaan + perintah buatan pemilik)
    const text = String(m.text || "").trim();
    if (text.startsWith("/")) {
      const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@.*$/, "");
      let custom = {}; try { custom = JSON.parse(t.cmds || "{}"); } catch (e) {}
      let reply = custom[cmd];
      if (reply === undefined) {
        if (cmd === "/start") reply = "Halo! Saya " + t.name + ".";
        else if (cmd === "/getme") reply = "Bot: " + t.name + " (@" + t.username + ")\nID: " + t.id;
        else if (cmd === "/help") reply = "Perintah:\n/start\n/getMe\n/help" + Object.keys(custom).map((k) => "\n" + k).join("");
      }
      if (reply) await q("insert into messages(chat_id,sender_id,text) values($1,$2,$3)", [chat, t.id, String(reply).slice(0, 2000)]);
    }
  }
}
async function insertMessage(chat, sender, b) {
  const [m] = await q(`with m as (insert into messages(chat_id,sender_id,text,media,mtype,reply_to,extra) values($1,$2,$3,$4,$5,$6,$7) returning *)
    select m.*, u.name as sender_name from m join users u on u.id=m.sender_id`,
    [chat, sender, String(b.text || "").slice(0, 4000), b.media || null, b.mtype || null, b.reply_to || null, b.extra ? String(b.extra).slice(0, 500) : null]);
  await deliver(chat, m, sender);
  return { ...m, id: Number(m.id), reply_to: m.reply_to ? Number(m.reply_to) : null };
}
app.post("/api/messages", auth, wrap(async (req, res) => {
  const b = req.body || {}, chat = Number(b.chat_id);
  const [c] = await q("select c.type,c.owner_id from members mb join chats c on c.id=mb.chat_id where mb.chat_id=$1 and mb.user_id=$2", [chat, req.uid]);
  if (!c) return res.sendStatus(403);
  if (c.type === "channel" && c.owner_id !== req.uid) return res.status(403).json({ error: "Hanya pemilik yang bisa posting di saluran" });
  if (!String(b.text || "").trim() && !b.media) return res.status(400).json({ error: "Pesan kosong" });
  res.json(await insertMessage(chat, req.uid, b));
}));
app.post("/api/read", auth, wrap(async (req, res) => {
  const chat = Number(req.body.chat_id), upto = Number(req.body.upto) || 0;
  if (!(await isMember(chat, req.uid))) return res.sendStatus(403);
  await q("insert into receipts(chat_id,user_id,dlv,rd) values($1,$2,$3,$3) on conflict(chat_id,user_id) do update set rd=greatest(receipts.rd,$3), dlv=greatest(receipts.dlv,$3)", [chat, req.uid, upto]);
  await pushState(chat); res.json({ ok: true });
}));
app.post("/api/block", auth, wrap(async (req, res) => {
  const id = Number(req.body.user_id);
  if (req.body.on) await q("insert into blocks(user_id,blocked_id) values($1,$2) on conflict do nothing", [req.uid, id]);
  else await q("delete from blocks where user_id=$1 and blocked_id=$2", [req.uid, id]);
  res.json({ ok: true });
}));
app.get("/api/blocks", auth, wrap(async (req, res) => res.json(await q("select u.id,u.name,u.username,u.photo from blocks b join users u on u.id=b.blocked_id where b.user_id=$1", [req.uid]))));


// ---------- hapus pesan ----------
app.delete("/api/messages/:id", auth, wrap(async (req, res) => {
  await q("delete from messages where id=$1 and sender_id=$2", [req.params.id, req.uid]);
  res.json({ ok: true });
}));

// ---------- sticker (gambar atau video, boleh bersuara) ----------
app.get("/api/stickers", auth, wrap(async (req, res) => {
  res.json(await q("select s.id,s.name,s.media,s.kind,s.audio,s.owner_id,u.name as owner from stickers s join users u on u.id=s.owner_id order by s.id desc limit 120"));
}));
app.post("/api/stickers", auth, wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.media || !["image", "video"].includes(b.kind)) return res.status(400).json({ error: "Sticker tidak valid" });
  await q("insert into stickers(owner_id,name,media,kind,audio) values($1,$2,$3,$4,$5)", [req.uid, String(b.name || "").slice(0, 30), b.media, b.kind, b.audio || null]);
  res.json({ ok: true });
}));
app.delete("/api/stickers/:id", auth, wrap(async (req, res) => {
  await q("delete from stickers where id=$1 and owner_id=$2", [req.params.id, req.uid]);
  res.json({ ok: true });
}));

// ---------- upload file besar (sampai 50 MB) lewat Supabase Storage, opsional ----------
app.post("/api/upload-url", auth, wrap(async (req, res) => {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_KEY, bucket = process.env.SUPABASE_BUCKET || "media";
  if (!url || !key) return res.json({ mode: "none" });
  const ext = String((req.body || {}).ext || "bin").replace(/[^a-z0-9]/gi, "").slice(0, 5) || "bin";
  const path = `${req.uid}/${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${ext}`;
  const r = await fetch(`${url}/storage/v1/object/upload/sign/${bucket}/${path}`, {
    method: "POST", headers: { Authorization: "Bearer " + key, apikey: key, "Content-Type": "application/json" }, body: "{}",
  });
  const j = await r.json().catch(() => ({}));
  const token = j.token || (j.url ? new URL(j.url, "http://x").searchParams.get("token") : null);
  if (!r.ok || !token) return res.status(502).json({ error: "Supabase: " + (j.message || j.error || r.status) });
  res.json({ mode: "supa", upload_url: `${url}/storage/v1/object/upload/sign/${bucket}/${path}?token=${token}`, public_url: `${url}/storage/v1/object/public/${bucket}/${path}` });
}));

// ---------- story ----------
app.post("/api/stories", auth, wrap(async (req, res) => {
  const b = req.body || {};
  await q("insert into stories(user_id,media,mtype,caption) values($1,$2,$3,$4)", [req.uid, b.media, b.mtype || "image", b.caption || ""]);
  res.json({ ok: true });
}));
app.get("/api/stories", auth, wrap(async (req, res) => {
  res.json(await q("select s.id,s.user_id,s.media,s.mtype,s.caption,s.created_at,u.name,u.username,u.photo from stories s join users u on u.id=s.user_id where s.created_at>now()-interval '24 hours' order by s.id"));
}));

// ---------- tema ----------
app.get("/api/themes", auth, wrap(async (req, res) => res.json(await q("select id,name,json from themes order by id desc limit 50"))));
app.post("/api/themes", auth, wrap(async (req, res) => {
  const { name, json } = req.body || {};
  if (!name || !json || json.length > 20000) return res.status(400).json({ error: "Tema tidak valid" });
  await q("insert into themes(name,json,owner) values($1,$2,$3)", [String(name).slice(0, 40), json, req.uid]);
  res.json({ ok: true });
}));

// ---------- bot ----------
app.get("/api/bots", auth, wrap(async (req, res) => res.json(await q("select id,username,name,bot_token as token,cmds from users where owner_id=$1 and is_bot=true", [req.uid]))));
app.post("/api/bots", auth, wrap(async (req, res) => {
  const { name, username } = req.body || {};
  if (!/^[a-z0-9_]{4,24}$/i.test(username || "") || !(name || "").trim()) return res.status(400).json({ error: "Nama dan username (4-24 huruf/angka/_) wajib" });
  try {
    const [u] = await q("insert into users(username,name,is_bot,owner_id,bot_token) values($1,$2,true,$3,$4) returning *", [username.toLowerCase(), name.trim(), req.uid, "temp" + crypto.randomBytes(4).toString("hex")]);
    const token = u.id + ":" + crypto.randomBytes(18).toString("hex");
    await q("update users set bot_token=$2 where id=$1", [u.id, token]);
    res.json({ id: u.id, username: u.username, name: u.name, token });
  } catch (e) { res.status(409).json({ error: "Username sudah dipakai" }); }
}));
app.post("/api/bots/:id/cmds", auth, wrap(async (req, res) => {
  const cmds = req.body && typeof req.body.cmds === "object" ? req.body.cmds : {};
  const clean = {};
  for (const k of Object.keys(cmds).slice(0, 40)) {
    const key = String(k).trim().toLowerCase();
    if (/^\/[a-z0-9_]{1,32}$/.test(key)) clean[key] = String(cmds[k]).slice(0, 2000);
  }
  await q("update users set cmds=$3 where id=$1 and owner_id=$2 and is_bot=true", [req.params.id, req.uid, JSON.stringify(clean)]);
  res.json({ ok: true, cmds: clean });
}));
// API bot ala Telegram: /bot<TOKEN>/getMe | getUpdates | sendMessage
app.all(/^\/bot([^/]+)\/(\w+)$/, express.json(), wrap(async (req, res) => {
  const [bot] = await q("select * from users where bot_token=$1 and is_bot=true", [req.params[0]]);
  if (!bot) return res.status(401).json({ ok: false, description: "Token bot tidak valid" });
  const p = { ...req.query, ...(req.body || {}) };
  if (req.params[1] === "getMe") return res.json({ ok: true, result: { id: bot.id, is_bot: true, first_name: bot.name, username: bot.username } });
  if (req.params[1] === "getUpdates") {
    const off = Number(p.offset) || 0, until = Date.now() + Math.min(Number(p.timeout) || 0, 8) * 1000;
    for (;;) {
      if (off) await q("delete from updates where bot_id=$1 and id<$2", [bot.id, off]);
      const rows = await q("select * from updates where bot_id=$1 and id>=$2 order by id limit 100", [bot.id, off]);
      if (rows.length || Date.now() >= until) return res.json({ ok: true, result: rows.map((r) => ({ update_id: Number(r.id), ...JSON.parse(r.payload) })) });
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  if (req.params[1] === "sendMessage") {
    const chat = Number(p.chat_id);
    if (!(await isMember(chat, bot.id))) return res.status(400).json({ ok: false, description: "Bot bukan anggota chat ini" });
    const m = await insertMessage(chat, bot.id, { text: p.text, reply_to: p.reply_to_message_id });
    return res.json({ ok: true, result: { message_id: m.id, chat: { id: chat }, text: m.text } });
  }
  res.status(404).json({ ok: false, description: "Method tidak dikenal" });
}));

// ---------- terjemahan tampilan (Groq, di-cache) ----------
app.post("/api/i18n", auth, wrap(async (req, res) => {
  const { lang, country, strings } = req.body || {};
  const src = JSON.stringify(strings || {});
  if (!lang || src.length > 12000) return res.status(400).json({ error: "Data tidak valid" });
  const key = lang + ":" + crypto.createHash("md5").update(src).digest("hex");
  const [c] = await q("select json from i18n where k=$1", [key]);
  if (c) return res.json({ strings: JSON.parse(c.json) });
  const gk = process.env.GROQ_API_KEY;
  if (!gk) return res.json({ strings: {} });
  for (const model of ["openai/gpt-oss-120b", "llama-3.3-70b-versatile"]) {
    try {
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST", headers: { Authorization: "Bearer " + gk, "Content-Type": "application/json" },
        body: JSON.stringify({ model, temperature: 0.2, response_format: { type: "json_object" }, messages: [
          { role: "system", content: "You translate app UI strings. Return ONLY a JSON object with exactly the same keys, values translated. Keep emoji, symbols and {placeholders} unchanged." },
          { role: "user", content: `Translate the values into the main language of ${country || lang} (language code ${lang}).\n${src}` }] }),
      });
      const j = await r.json();
      const out = JSON.parse(j.choices[0].message.content);
      await q("insert into i18n(k,json) values($1,$2) on conflict do nothing", [key, JSON.stringify(out)]);
      return res.json({ strings: out });
    } catch (e) { /* coba model lain */ }
  }
  res.json({ strings: {} });
}));

// ---------- tandai terkirim (dipanggil saat aplikasi penerima aktif) ----------
async function markDelivered(uid) {
  await q(`insert into receipts(chat_id,user_id,dlv)
    select m.chat_id, $1, max(m.id) from messages m join members mb on mb.chat_id=m.chat_id and mb.user_id=$1
    where m.sender_id<>$1 and m.sender_id not in (select blocked_id from blocks where user_id=$1)
    group by m.chat_id
    on conflict(chat_id,user_id) do update set dlv=greatest(receipts.dlv, excluded.dlv)`, [uid]);
}

module.exports = app;
