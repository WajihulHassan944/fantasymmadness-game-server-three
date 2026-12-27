'use strict';
/* Fight Video Management for the existing Shadow Fight Registry. Administrators only.
   It writes two fields of a registry record, matchVideoUrl and fightVideo, and nothing else: no scores, status, prizes, affiliates or accounts. */
const V = require('./instant-play/videos');
const WEEK = 7 * 864e5, CONTROL = ['gaOTSMB6hLQ', 'lGXQFpdtGQY'];

module.exports = function mountFightVideos({ app, mongoose, verifyAdminToken, Shadow, ask = fetch }) {
  const FIELDS = 'matchVideoUrl fightVideo', told = []; let sane = 0;
  async function once(id) {
    try { const r = await ask('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id), { signal: AbortSignal.timeout(6000) }); const j = r.status === 200 ? await r.json() : {}; return { status: r.status, title: j.title, channel: j.author_name, url: j.author_url }; } catch (e) { return { status: 0 }; }
  }
  /* A "no" counts only while YouTube is answering this server properly. Otherwise one bad moment could switch every video off. */
  async function look(id) {
    const a = await once(id); if (a.status === 200) { sane = Date.now(); return V.read(id, a); } if (!V.read(id, a)) return null;
    if (Date.now() - sane > 60000) { for (const c of CONTROL) if (c !== id && (await once(c)).status === 200) { sane = Date.now(); break; } if (Date.now() - sane > 60000) return null; }
    return V.read(id, a);
  }
  /* This server's own answer first. If YouTube does not answer it, what the administrator's browser was told a moment ago. */
  const found = async (id, seen) => await look(id) || (seen && typeof seen === 'object' ? V.read(id, seen) : null);
  const row = m => { const link = m.matchVideoUrl || '', s = V.status(link, m.fightVideo); return { ...s, id: String(m._id), link, ytId: s.id || '', better: V.better(link, s), playing: V.play(m) }; };
  /* saved only if the link is still the one that was checked, and never counted as an edit of the fight */
  const store = (m, check) => Shadow.updateOne({ _id: m._id, matchVideoUrl: m.matchVideoUrl }, { $set: { fightVideo: check } }, { timestamps: false });
  const changed = () => told.forEach(f => f());
  const keepOld = (old, c) => ({ ...c, ...(old?.id === c.id ? { ...(typeof old.allowed === 'boolean' ? { allowed: old.allowed } : {}), ...(old.plays ? { plays: old.plays } : {}) } : {}), at: Date.now() });

  const guard = f => async (req, res) => { res.set('Cache-Control', 'no-store'); try { res.json(await f(req)); } catch (e) { if (!e.status) console.error('Fight videos:', e.message); res.status(e.status || 500).json({ code: e.code || 'SERVER', message: e.status ? e.message : 'Something went wrong. Nothing was changed. Please try again.' }); } };
  const no = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
  const pick = async id => (mongoose.isValidObjectId(id) && await Shadow.findById(id).select(FIELDS).lean()) || no(404, 'NO_FIGHT', 'That fight is not in the registry.');
  const base = '/api/admin/fight-videos';

  app.get(base, verifyAdminToken, guard(async () => ({ videos: (await Shadow.find().select(FIELDS).lean()).map(row) })));
  /* What a link is, before anything is saved. */
  app.post(base + '/look', verifyAdminToken, guard(async req => {
    const link = String(req.body?.link || '').trim(), id = V.idOf(link); if (!id) return V.status(link || 'x', null); const c = await found(id, req.body?.seen);
    return c ? V.status(link, c) : { id, status: 'unchecked', why: 'YouTube did not answer. Please try again in a moment.' };
  }));
  /* Checks links again, a few at a time. "plays" is what the administrator's own browser saw when it played the video. */
  app.post(base + '/check', verifyAdminToken, guard(async req => {
    const L = Array.isArray(req.body?.items) ? req.body.items.slice(0, 8) : []; if (!L.length) no(400, 'NO_FIGHTS', 'Choose at least one fight.');
    const videos = await Promise.all(L.map(async x => {
      const m = await pick(String(x?.id || '')), id = V.idOf(m.matchVideoUrl); if (!id) return row(m); const c = await found(id, x.seen); if (!c) return { ...row(m), late: true };
      const check = keepOld(m.fightVideo, c); if (x.ytId === id && ['yes', 'no'].includes(x.plays)) check.plays = x.plays; await store(m, check); return row({ ...m, fightVideo: check });
    })); changed(); return { videos };
  }));
  /* Adds, replaces, approves or removes one fight's video. */
  app.put(base + '/:id', verifyAdminToken, guard(async req => {
    const m = await pick(String(req.params.id)), b = req.body || {}, link = String(b.link || '').trim(); if (link.length > 300) no(400, 'BAD_LINK', 'That link is too long.');
    let check = null; if (link) {
      const id = V.idOf(link); if (!id) no(400, 'BAD_LINK', 'Please paste a YouTube video link. It starts with https://www.youtube.com/ or https://youtu.be/');
      const c = await found(id, b.seen); if (!c) no(503, 'YOUTUBE_BUSY', 'YouTube did not answer, so nothing was changed. Please try again in a moment.');
      check = keepOld(m.fightVideo, c); if (typeof b.allowed === 'boolean') check.allowed = b.allowed; if (['yes', 'no'].includes(b.plays)) check.plays = b.plays;
      const s = V.status(link, check); if (s.status === 'broken' || s.status === 'restricted') no(400, 'WILL_NOT_PLAY', s.why + ' Nothing was changed.');
    }
    await Shadow.updateOne({ _id: m._id }, link ? { $set: { matchVideoUrl: link, fightVideo: check } } : { $set: { matchVideoUrl: '' }, $unset: { fightVideo: 1 } }); changed();
    return { video: row(await pick(String(m._id))) };
  }));

  /* Links typed on the older edit and scoring screens are checked by themselves, and every saved check is repeated weekly. A few at a time, never while a customer waits. */
  let busy = null; const tried = new Map();
  function auto(rows) {
    return busy ||= (async () => {
      const due = rows.filter(m => { const id = V.idOf(m.matchVideoUrl), c = m.fightVideo; return id && Date.now() - (tried.get(id) || 0) > 1800000 && (c?.id !== id || Date.now() - (c.at || 0) > WEEK); }).slice(0, 6); let n = 0;
      for (const m of due) { tried.set(V.idOf(m.matchVideoUrl), Date.now()); const c = await look(V.idOf(m.matchVideoUrl)); if (c) { await store(m, keepOld(m.fightVideo, c)); n++; } } if (n) changed(); return n;
    })().catch(e => { console.error('Fight videos will be checked again later:', e.message); return 0; }).finally(() => { busy = null; });
  }
  return { auto, onChange: f => told.push(f) };
};
