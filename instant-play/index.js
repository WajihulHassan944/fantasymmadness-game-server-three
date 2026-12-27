'use strict';
/* FM INSTANT PLAY, game server.
   - Its own collections only (names start with instantplay_). It never writes to users, wallets, fights, scores or affiliates.
   - There is no payment code here. The $5 entry is pretend money, and REAL_MONEY cannot be switched on by a setting.
   - The fight, its maximum and its target are chosen and kept here. A customer receives them only after the card is locked. */
const crypto = require('crypto');
const R = require('./rules'), makeVault = require('./vault'), { fromRegistry, listing, finalized, named } = require('./registry'), VERIFIED = require('./verified'), A = require('./artwork'), { play: playVideo } = require('./videos');
const REAL_MONEY = false, SIM_START = 50;
const DEFAULTS = Object.freeze({ open: true, freeOn: true, paidOn: true, sports: { boxing: true, mma: true, kickboxing: true, bareknuckle: true, wrestling: true }, pct: 60, showTarget: false, win: 500, play: 50, fee: 5, prize: null, max: 20, minFree: 0, restAfter: 0, staff: '', rev: 4 });
const err = (status, code, message, extra) => Object.assign(new Error(message), { status, code, extra });
const clone = x => JSON.parse(JSON.stringify(x));
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const cut = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const dayKey = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

module.exports = function mountInstantPlay({ app, mongoose, verifyToken, verifyAdminToken, requirePlayer, checkPlayEligibility, rateLimit, User, Shadow, ProWrestlingMatch, testers = [], cloudinary = null, videos = null }) {
  /* The private preview of the fm-instant-play branch turns itself on, in test mode only. The live server needs its settings. */
  const preview = process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_GIT_COMMIT_REF === 'fm-instant-play';
  /* THE LAUNCH VERSION. Only as the live production release does it open to customers. Anywhere else it stays private like before. */
  const live = process.env.VERCEL_ENV === 'production' && process.env.INSTANT_PLAY_ENV !== 'off';
  if (!live && process.env.INSTANT_PLAY_ENV !== 'on' && !(preview && !process.env.INSTANT_PLAY_ENV)) { console.log('FM INSTANT PLAY is off. It runs only where INSTANT_PLAY_ENV=on.'); return null; }
  /* Private testing keeps everything in its own instantplaytest_ collections, so nothing from a test can appear at launch. */
  const box = !live && (process.env.INSTANT_PLAY_TEST === 'on' || preview) ? 'instantplaytest_' : 'instantplay_';
  /* The lock is made from the server's existing secret, so no new key has to be handled. Testing and launch have different locks. INSTANT_PLAY_KEY replaces it. */
  const keyFor = name => process.env.INSTANT_PLAY_KEY || (process.env.JWT_SECRET ? crypto.createHmac('sha256', process.env.JWT_SECRET).update(name).digest('hex') : ''), key = keyFor(box === 'instantplaytest_' ? 'fm-instant-play-test' : 'fm-instant-play');
  const vault = makeVault(key), Mixed = mongoose.Schema.Types.Mixed, opt = { versionKey: false, minimize: false };
  const mk = (name, shape, index = []) => { const s = new mongoose.Schema({ _id: String, ...shape }, { ...opt, collection: box + name.toLowerCase() }); index.forEach(i => s.index(i)); return mongoose.models['InstantPlay' + name] || mongoose.model('InstantPlay' + name, s); };
  const Fight = mk('Fights', { src: String, sport: String, a: String, b: String, date: String, venue: String, rounds: Number, on: Boolean, status: String, ver: Boolean, sample: Boolean, video: String, vurl: String, style: Number, image: String, regImage: String, broken: Boolean, feat: Boolean, women: Boolean, look: Mixed, moves: Mixed, ia: String, ib: String, enc: String, version: Number, regHash: String, regOk: Boolean, uses: { type: Number, default: 0 }, at: Number }, [{ sport: 1, status: 1 }]);
  const Player = mk('Players', { who: String, held: { type: Mixed, default: {} }, topups: { type: Number, default: 0 } });
  const Challenge = mk('Challenges', { playerId: String, who: String, sport: String, rounds: Number, mode: String, posterId: String, status: String, seen: Boolean, repeat: Boolean, pct: Number, fee: Number, prize: Number, reward: Mixed, open: Boolean, code: String, sealed: String, fightId: String, fightVersion: Number, picks: Mixed, cur: Number, at: Number, day: String, lockedAt: Number, doneAt: Number, score: Number, target: Number, max: Number, sum: Mixed, win: Boolean, coins: Number, net: String }, [{ playerId: 1, at: -1 }, { status: 1, doneAt: -1 }]);
  const Config = mk('Config', { data: Mixed, order: Mixed, sponsors: Boolean });
  const Log = mk('Log', { at: Number, kind: String, text: String, entry: String, who: String }, [{ at: -1 }]);
  /* One record per player while a challenge is open, and one per submitted card. The database refuses a second record
     with the same id, so two taps can never both succeed, whatever order they arrive in. */
  const Claim = mk('Claims', { challengeId: String, at: Number });
  const claim = async (id, challengeId) => { try { await Claim.create({ _id: id, challengeId, at: Date.now() }); return true; } catch (e) { if (e.code === 11000 || /duplicate key/i.test(e.message)) return false; throw e; } };
  const freeSlot = (player, challengeId) => Claim.deleteOne({ _id: 'player:' + player, challengeId });
  const Poster = mk('Posters', { type: String, body: Buffer, v: String });
  const Art = mk('Artwork', { url: String, kind: String, ok: Boolean, use: String, w: Number, h: Number, why: String, cut: Boolean, at: Number }), ArtPick = mk('Artpicks', { art: String });

  /* ---------- small helpers ---------- */
  const note = (kind, text, who = '', entry = '') => Log.create({ _id: crypto.randomUUID(), at: Date.now(), kind, text: cut(text, 240), who, entry }).catch(e => console.error('Instant Play log failed:', e.message));
  async function config() { const c = await Config.findById('main').lean(); return { cfg: { ...clone(DEFAULTS), ...(live ? { paidOn: false } : {}), ...(c?.data || {}), sports: { ...DEFAULTS.sports, ...(c?.data?.sports || {}) } }, order: c?.order || null, sponsors: c?.sponsors === true }; }
  const official = f => vault.open('fight:' + f._id, f.enc);
  const secret = e => vault.open('challenge:' + e._id, e.sealed);
  const sealCode = s => sha(['FMIP', s.fightId, s.pct, s.max, s.target, s.salt, s.x].join('|')).slice(0, 20).toUpperCase().match(/.{5}/g).join('-');
  /* A registry fight counts only after its copy has been compared with the registry and passed. */
  const playable = f => { if ((f.src === 'registry' && f.regOk !== true) || f.status !== 'approved' || !f.on || f.video === 'unavailable' || !f.enc || !R.ROUNDS[f.sport]?.includes(f.rounds)) return null; let off; try { off = official(f); } catch (e) { return null; } return R.officialErrors(f.sport, off, f.rounds).length ? null : off; };
  const wrongRounds = (sport, n) => { if (!R.ROUNDS[sport].includes(n)) throw err(400, 'BAD_ROUNDS', `${R.SPORTS[sport].name} is played over ${R.isWr(sport) ? 'one match' : R.ROUNDS[sport].join(' or ') + ' rounds'}. This fight was scheduled for ${n}.`); };
  /* Registry pictures, kept from the last reading of the registry. */
  let reg = { at: 0, busy: null, show: new Map(), vids: new Map() }; 
  /* Card artwork: the owner's choice for a fight, or the best picture that passed its check. See artwork.js. */
  let art = { seen: new Map(), pick: new Map(), busy: null }; const artId = u => sha(u).slice(0, 24), shows = id => A.resolve(reg.show.get(id), art.pick.get(id) || 'auto', u => art.seen.get(artId(u)));
  const photos = id => { const { how, why, ...x } = shows(id); return x; };
  const upload = cloudinary?.config?.().api_key ? async (from, public_id) => (await cloudinary.uploader.upload(from, { public_id, overwrite: false, resource_type: 'image', timeout: 45000 })).secure_url : null;
  /* New pictures are checked a few at a time after a reading of the registry, never while a customer waits. A pause or an outage only means it is tried again. */
  async function readyArt(show) {
    const want = new Map(); for (const d of show.values()) for (const [u, kind] of [[d.ra, 'photo'], [d.rb, 'photo'], [d.rp, 'poster']]) if (u && !art.seen.has(artId(u))) want.set(u, kind);
    const one = async ([url, kind], up) => { try { const x = await A.prepare(url, kind, { upload: up, hash: artId }); if (x.why === 'background' && upload) return url; const row = { url: url.slice(0, 400), kind, ...x, at: Date.now() }; await Art.updateOne({ _id: artId(url) }, { $set: row }, { upsert: true }); art.seen.set(artId(url), row); } catch (e) { console.error('Instant Play artwork will be tried again:', e.message); } return null; };
    const L = [...want].slice(0, 24), left = []; for (let i = 0; i < L.length; i += 8) left.push(...(await Promise.all(L.slice(i, i + 8).map(x => one(x, null)))).filter(Boolean)); for (const u of left.slice(0, 2)) await one([u, want.get(u)], upload);
  }
  async function loadArt() { const [a, b] = await Promise.all([Art.find().lean(), ArtPick.find().lean()]); art.seen = new Map(a.map(x => [x._id, x])); art.pick = new Map(b.map(x => [x._id, x.art])); }
  const poster = f => ({ id: f._id, sport: f.sport, a: f.a, b: f.b, date: f.date, venue: f.venue, rounds: f.rounds, style: f.style, image: f.broken ? '' : f.image || '', feat: f.feat, ia: f.ia, ib: f.ib, sample: !!f.sample, ...photos(f._id), ready: true });
  const nameOf = u => cut(u?.playerName, 24) || cut(u?.firstName, 24) || 'Player';
  /* Kept for three seconds and cleared on every owner change, so a busy page does not unlock every fight each time. */
  let memo = null; const clear = () => { memo = null; };
  async function fightsNow(sport, pct) { if (memo && memo.pct === pct && Date.now() - memo.at < 3000) return memo.L.filter(x => !sport || x.f.sport === sport); const at = Date.now(), all = await readFights(pct); memo = { pct, at, L: all }; return all.filter(x => !sport || x.f.sport === sport); }
  /* The library follows the Shadow Fight Registry by itself: read at most once a minute, never written to.
     - Every fight on display is listed. One that is not ready is listed as Coming Soon or Not Yet Available, and can never be dealt.
     - A fight becomes playable when an administrator has finalized it in the registry AND every scoring check here passes
       (all rounds, all numbers, one winner per round, a valid finish, the right number of rounds for its sport).
     - The past fights the owner already verified stay in on their fingerprint.
     - Corrected scores on a finalized fight are picked up. A fight that is removed, switched off, reopened or used in an open mystery contest stops being dealt.
     Challenges already dealt keep their own sealed copy, so nothing here can change a card in progress. */
  async function registryRows() {
    const who = { path: 'fighterAId fighterBId', select: 'displayName primaryImage' }, q = Shadow.find({}, { userPredictions: 0, AffiliateIds: 0, aiScoutingReport: 0, matchDescription: 0 });
    return [...await (q.populate ? q.populate(who) : q).lean(), ...(ProWrestlingMatch ? await ProWrestlingMatch.find().lean() : [])].map(named);
  }
  /* One registry record as it is now: what may be shown, and whether its scores are complete, valid and finalized. */
  const print = (id, off) => sha('fmip|' + id + '|' + JSON.stringify(off)).slice(0, 24);
  function weigh(m) { const d = listing(m), x = fromRegistry(m), good = !!d && !!x.f && R.ROUNDS[x.f.sport].includes(x.f.rounds), hash = good ? print(x.id, x.off) : ''; return { d, x, good, hash, ok: good && (finalized(m) || VERIFIED[x.id] === hash) }; }
  const copyPrint = f => { try { return print(f._id.slice(4), official(f)); } catch (e) { return 'unreadable'; } };
  /* The last check, made at the moment a fight is about to be dealt: is it still switched on here, and does the registry record, read again now, hold exactly these scores? */
  async function sameNow(f) {
    const cur = await Fight.findById(f._id).lean(); if (!cur || cur.version !== f.version || !playable(cur)) return false; if (f.src !== 'registry') return true;
    const id = f._id.slice(4), who = { path: 'fighterAId fighterBId', select: 'displayName primaryImage' }; let m = null;
    if (mongoose.isValidObjectId(id)) { m = await Shadow.findById(id).populate(who).lean(); if (!m && ProWrestlingMatch) m = await ProWrestlingMatch.findById(id).lean(); }
    const w = m && weigh(named(m)); return !!w && w.good && w.x.f.sport === f.sport && w.x.f.rounds === f.rounds && w.hash === copyPrint(f);
  }
  /* Held out of play at launch until the owner has verified the official results: Graidia v Whittaker, Holloway v Gaethje, Toney v Jirov.
     The owner's switch in the back office puts each one back. The registry itself is not touched. */
  const HELD = new Set(['6702e576c59fc102b84623ed', '670e71f13a56df6bee85e7da', '66ee19d922a1cfee02c10738'].map(x => 'reg-' + x)), startsOn = id => !(live && HELD.has(id));
  /* Once, at the first public reading: the owner's own settings, posters, video links and fight choices come over from private testing.
     No player, challenge, score, balance or log is copied, and the test records are left as they are. */
  async function carryOver() {
    if (!live || await Fight.estimatedDocumentCount()) return;
    const from = n => mongoose.connection.db.collection('instantplaytest_' + n), old = makeVault(keyFor('fm-instant-play-test')), add = (M, x) => M.create(x).catch(e => { if (e.code !== 11000) throw e; });
    for (const c of await from('config').find().toArray()) await add(Config, c._id === 'main' ? { ...c, data: { ...(c.data || {}), paidOn: false } } : c); /* Launch is free play only. The planned entry amount is kept. */
    for (const p of await from('posters').find().toArray()) await add(Poster, { ...p, body: Buffer.from(p.body.buffer || p.body) });
    for (const f of await from('fights').find().toArray()) try { await add(Fight, { ...f, enc: vault.lock('fight:' + f._id, old.open('fight:' + f._id, f.enc)), regHash: '', regOk: false, uses: 0, ...(startsOn(f._id) ? {} : { on: false }) }); } catch (e) { console.error('Instant Play could not carry a test fight over:', e.message); }
  }
  const after = job => { try { globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(job); } catch (e) { /* it carries on with the next request */ } };
  async function readRegistry() {
    await carryOver();
    const rows = await registryRows(), show = new Map(), vids = new Map(rows.map(m => ['reg-' + String(m._id), playVideo(m)])), tally = { same: 0, fixed: [], shut: [] }, have = new Map((await Fight.find({ src: 'registry' }).lean()).map(f => [f._id, f])), fresh = [];
    for (const m of rows) {
      const id = 'reg-' + String(m._id), old = have.get(id), { d, x, good, hash, ok } = weigh(m); if (d) show.set(id, d); have.delete(id);
      if (!old) { if (ok) try { await Fight.create({ _id: id, src: 'registry', ...x.f, on: startsOn(id), status: 'approved', ver: true, sample: false, video: 'simulation', image: '', enc: vault.lock('fight:' + id, x.off), version: 1, regHash: hash, regOk: true, uses: 0, at: Date.now() }); fresh.push(`${x.f.a} vs ${x.f.b}`); } catch (e) { if (e.code !== 11000 && !/duplicate key/i.test(e.message)) throw e; } continue; }
      /* Every reading opens the copy itself and compares every score, so the registry is always the one record that counts. */
      const first = !old.regHash, changed = good && (copyPrint(old) !== hash || old.sport !== x.f.sport || old.rounds !== x.f.rounds), set = {};
      if (ok && changed) { Object.assign(set, { regHash: hash, enc: vault.lock('fight:' + id, x.off), sport: x.f.sport, rounds: x.f.rounds, version: (old.version || 1) + 1 }); tally.fixed.push(`${old.a} vs ${old.b}`); }
      else if (good && !changed && old.regHash !== hash) set.regHash = hash;
      const on = good && (ok || !changed); if (old.regOk !== on) set.regOk = on; if (first) { if (on && !changed) tally.same++; else if (!on) tally.shut.push(`${old.a} vs ${old.b}`); }
      /* The video always follows the registry: a link that was added, replaced, approved or removed there is used here. */
      if (x.f && x.f.vurl !== (old.vurl || '')) set.vurl = x.f.vurl;
      if (Object.keys(set).length) await Fight.updateOne({ _id: id, version: old.version }, { $set: set });
    }
    if (rows.length) for (const f of have.values()) if (f.regOk !== false) { tally.shut.push(`${f.a} vs ${f.b}`); await Fight.updateOne({ _id: f._id }, { $set: { regOk: false } }); }
    if (fresh.length) note('owner', `${fresh.length} finished ${fresh.length === 1 ? 'fight' : 'fights'} joined from the registry: ${fresh.join(', ')}`, 'Registry'); if (tally.fixed.length) note('owner', `Scores updated to match the registry: ${tally.fixed.join(', ')}`, 'Registry');
    if (tally.same || tally.shut.length) note('owner', `Score check: ${tally.same} imported ${tally.same === 1 ? 'fight matches' : 'fights match'} the registry exactly, ${tally.fixed.length} corrected, ${tally.shut.length} taken out of play${tally.shut.length ? ': ' + tally.shut.join(', ') : ''}`, 'Registry');
    await loadArt().catch(e => console.error('Instant Play artwork list:', e.message)); reg.show = show; reg.vids = vids; reg.at = Date.now();
    if (live && videos) after(videos.auto(rows.filter(m => m.gameMode !== 'PRO_WRESTLING')));
    if (!art.busy) { art.busy = readyArt(show).catch(e => console.error('Instant Play artwork:', e.message)).finally(() => { art.busy = null; clear(); }); after(art.busy); }
  }
  videos?.onChange(() => { reg.at = 0; clear(); });
  const follow = () => Date.now() - reg.at < 60000 ? null : (reg.busy ||= readRegistry().catch(e => { console.error('Instant Play could not read the registry:', e.message); reg.at = Date.now() - 45000; }).finally(() => { reg.busy = null; }));
  /* Fights to show that cannot be played yet. No scores and no reason beyond the label. A fight the owner turned off in Instant Play is not shown. */
  const pair = f => [f.sport, ...[f.a, f.b].map(x => x.toLowerCase()).sort(), f.date].join('|');
  async function waiting(L) {
    const ready = new Set(L.map(x => x.f._id)), seen = new Set(L.map(x => pair(x.f))), off = new Set((await Fight.find({ src: 'registry', on: false }).select('_id').lean()).map(f => f._id)), out = [];
    for (const [id, d] of reg.show) { const k = pair(d); if (ready.has(id) || off.has(id) || seen.has(k)) continue; seen.add(k); const { final, ra, rb, rp, ...f } = d; out.push({ ...f, ...photos(id), id, image: '', ready: false, label: final ? 'Not Yet Available' : 'Coming Soon' }); }
    return out;
  }
  async function readFights(pct) { await follow(); const L = await Fight.find({ status: 'approved', on: true }).lean(), out = []; for (const f of L) { const off = playable(f); if (!off) continue; const max = R.maxScore(f.sport, off); if (R.reachable(f.sport, off, R.targetAt(max, pct))) out.push({ f, off, max }); } return out; }
  /* Typical number ranges need enough fights that they say nothing about one of them. */
  function typical(L) { const out = {}; for (const k in R.SPORTS) { const M = L.filter(x => x.f.sport === k && !x.f.sample); if (M.length < 8) continue; const all = M.flatMap(x => x.off.stats.flat()); out[k] = R.SPORTS[k].stats.map((_, q) => { const v = all.map(r => r[q]).sort((a, b) => a - b), at = p => v[Math.floor(p * (v.length - 1))]; return [at(.1), at(.9)]; }); } return out; }
  const balanceOf = (p, E) => SIM_START + p.topups * 50 + E.filter(e => e.status !== 'void').reduce((t, e) => t - (e.fee || 0) + (e.status === 'done' && e.win ? e.prize || 0 : 0), 0);
  async function playerFor(req) {
    const id = String(req.user?.id || req.user?._id || ''); if (!mongoose.isValidObjectId(id)) throw err(401, 'SIGN_IN', 'Please sign in to play.');
    const user = await User.findById(id).select('playerName firstName email verified dateOfBirth residenceState selfExcludedUntil').lean(); if (!user) throw err(401, 'SIGN_IN', 'Please sign in to play.');
    let p = await Player.findById(id).lean(); if (!p) { try { await Player.create({ _id: id, who: nameOf(user) }); } catch (e) { if (e.code !== 11000) throw e; } p = await Player.findById(id).lean(); }
    p.activeId = (await Claim.findById('player:' + id).lean())?.challengeId || null;
    if (p.who !== nameOf(user)) { p.who = nameOf(user); await Player.updateOne({ _id: id }, { $set: { who: p.who } }); }
    return { id, user, p };
  }

  /* ---------- what a customer may see ---------- */
  function publicEntry(e) {
    const o = { id: e._id, posterId: e.posterId || null, sport: e.sport, rounds: e.rounds, mode: e.mode, pct: e.pct, fee: e.fee, prize: e.prize, reward: e.reward, repeat: !!e.repeat, open: !!e.open, code: e.code, at: e.at, picks: e.picks, cur: e.cur || 0, lockedAt: e.lockedAt || null, phase: e.status === 'card' ? 'card' : 'reveal', shown: 0, status: e.status };
    if (e.status === 'card' && e.open) o.target = secret(e).target;
    if (e.status === 'done') { const s = secret(e); Object.assign(o, { fightId: s.fightId, max: s.max, target: s.target, salt: s.salt, x: s.x, score: e.score, sum: e.sum, win: e.win, coins: e.coins, doneAt: e.doneAt, proof: { off: s.off, a: s.f.a, b: s.f.b, date: s.f.date, venue: s.f.venue, max: s.max, ver: s.f.ver, src: s.f.src }, /* the video as it is now, so a repaired link also works for a fight that was already played */ fight: reg.vids.has(s.fightId) ? { ...s.f, vurl: reg.vids.get(s.fightId) } : s.f }); }
    return o;
  }
  const mine = id => Challenge.find({ playerId: id }).sort({ at: -1 }).limit(400).lean();
  async function myState(me, cfg, E) {
    const act = me.p.activeId && E.find(e => e._id === me.p.activeId && e.status !== 'void'), done = E.filter(e => e.status === 'done' && e.seen);
    const jur = checkPlayEligibility(me.user);
    return { who: me.p.who, active: act ? publicEntry(act) : null, entries: done.slice(0, 60).map(publicEntry), older: Math.max(0, done.length - 60), balance: balanceOf(me.p, E), coins: E.reduce((t, e) => t + (e.coins || 0), 0), topups: me.p.topups, paid: jur ? { code: jur.code, message: jur.message } : null };
  }

  /* ---------- choosing the hidden fight ---------- */
  const checked = f => f.src === 'registry' && f.ver === true && !f.sample;
  async function hold(me, sport, posterId, mode, cfg) {
    const all = (await fightsNow(sport, cfg.pct)).filter(x => !cfg.restAfter || (x.f.uses || 0) < cfg.restAfter), name = R.SPORTS[sport].name;
    const E = await mine(me.id), played = new Set(E.filter(e => e.status !== 'void').map(e => e.fightId)), h = me.p.held?.[sport], was = h && all.find(x => x.f._id === h);
    /* The held fight stays held, so nobody can reopen the window to shop for an easier one. */
    if (was && !(mode === 'paid' && (played.has(h) || !checked(was.f)))) return { ...was, repeat: played.has(h), E };
    let L = all.filter(x => x.f._id !== posterId && !played.has(x.f._id)), repeat = false;
    /* The $5 competition only ever uses real registry fights whose scores the owner has marked as checked. Sample fights are for free play. */
    if (mode === 'paid') { if (!all.some(x => checked(x.f))) throw err(409, 'NOT_CHECKED', `There is no verified ${name} fight for a $${cfg.fee} entry yet. You can play ${name} free, or pick another sport. Nothing was charged.`); L = L.filter(x => checked(x.f)); }
    if (!L.length && mode === 'paid') throw err(409, 'NO_NEW_FIGHT', `You have already seen the result of every ${name} fight, so a $${cfg.fee} entry would not be fair. You can still play ${name} free, or pick another sport.`);
    if (!L.length) { L = all.filter(x => x.f._id !== posterId); repeat = true; }
    if (!L.length) { note('alert', `${name} has no fight to assign. A player was sent back.`); throw err(409, 'EMPTY_CATEGORY', `No ${name} challenge is available right now. Nothing was charged. Pick another sport.`); }
    const x = L[crypto.randomInt(L.length)]; await Player.updateOne({ _id: me.id }, { $set: { ['held.' + sport]: x.f._id } }); return { ...x, repeat, E };
  }
  /* Dealing: the held fight is checked against the registry once more. If anything differs, the registry is read again and another fight is held. */
  async function holdChecked(...a) {
    for (let i = 0; i < 3; i++) { const h = await hold(...a); if (await sameNow(h.f)) return h; reg.at = 0; clear(); await follow(); }
    throw err(409, 'EMPTY_CATEGORY', 'That challenge is being updated. Nothing was charged. Please try again in a moment.');
  }
  function checkOpen(cfg, sport, mode) {
    if (!R.isSport(sport)) throw err(400, 'BAD_SPORT', 'Please pick one of the five sports.');
    if (!cfg.open || (!cfg.freeOn && !cfg.paidOn)) throw err(409, 'CLOSED', 'Instant Play is closed right now. Please check back soon.');
    if (!cfg.sports[sport]) throw err(409, 'SPORT_OFF', `${R.SPORTS[sport].name} challenges are switched off right now. Please pick another sport.`);
    if (mode && !['free', 'paid'].includes(mode)) throw err(400, 'BAD_MODE', 'Please choose free play or the simulated entry.');
    if (mode && !(mode === 'free' ? cfg.freeOn : cfg.paidOn)) throw err(409, 'MODE_OFF', `${mode === 'free' ? 'Free' : 'Paid'} challenges are switched off right now.`);
  }
  async function start(req) {
    const { cfg } = await config(), sport = String(req.body?.sport || ''), mode = String(req.body?.mode || 'free'), posterId = cut(req.body?.posterId, 60) || null; checkOpen(cfg, sport, mode);
    const me = await playerFor(req), again = async () => { const slot = await Claim.findById('player:' + me.id).lean(), q = { activeId: slot?.challengeId || null }, e = q.activeId && await Challenge.findById(q.activeId).lean(); return { q, e: e && e.status !== 'void' ? e : null }; };
    if (me.p.activeId) { const { q, e } = await again(); if (e && !(e.status === 'done' && e.seen)) return { entry: publicEntry(e), resumed: true }; if (q.activeId && (e || Date.now() - (parseInt(String(q.activeId).slice(1, 10), 36) || 0) > 30000)) await freeSlot(me.id, q.activeId); }
    if (mode === 'paid') {
      const no = checkPlayEligibility(me.user); if (no) throw err(403, no.code, no.message);
      if (String(cfg.staff || '').toLowerCase().split(/[\s,;]+/).includes(String(me.user.email).toLowerCase())) throw err(403, 'STAFF', 'Staff accounts cannot use paid entry. You can play free.');
    }
    const { f, off, max, repeat, E } = await holdChecked(me, sport, posterId, mode, cfg), live = E.filter(e => e.status !== 'void'), today = dayKey(Date.now());
    if (cfg.max && live.filter(e => e.mode === mode && e.day === today).length >= cfg.max) { note('limit', `Daily limit of ${cfg.max} ${mode} challenges reached`, me.p.who); throw err(429, 'LIMIT', `You have used all ${cfg.max} ${mode} challenges for today. Come back tomorrow.`); }
    if (mode === 'paid') {
      const k = live.filter(e => e.mode === 'free' && e.status === 'done').length;
      if (k < cfg.minFree) throw err(403, 'ENTRY_REQ', `Finish ${cfg.minFree} free ${cfg.minFree === 1 ? 'challenge' : 'challenges'} first. You have finished ${k}.`);
      if (balanceOf(me.p, E) < cfg.fee) throw err(402, 'NO_BALANCE', 'Your simulated balance is too low for this entry. You can add more pretend money for free.');
    }
    /* One database step claims the player's only slot. A double tap finds it taken and gets the same challenge back. */
    const id = 'c' + Date.now().toString(36).padStart(9, '0') + crypto.randomBytes(8).toString('hex');
    const got = await claim('player:' + me.id, id);
    if (!got) { for (let i = 0; i < 40; i++) { const { e } = await again(); if (e) return { entry: publicEntry(e), resumed: true }; await new Promise(r => setTimeout(r, 75)); } throw err(409, 'BUSY', 'Your challenge is being set up. Please try again in a moment.'); }
    await Player.updateOne({ _id: me.id }, { $unset: { ['held.' + sport]: 1 } });
    const s = { fightId: f._id, pct: cfg.pct, max, target: R.targetAt(max, cfg.pct), salt: crypto.randomBytes(16).toString('hex'), off, x: JSON.stringify(off), f: { ...poster(f), ver: !!f.ver, src: f.src, vurl: f.vurl || '', women: f.women, look: f.look, moves: f.moves } };
    const blank = () => ({ a: R.SPORTS[sport].stats.map(() => ''), b: R.SPORTS[sport].stats.map(() => ''), w: '', f: '', ...(R.isWr(sport) ? { t: '' } : {}) }), paid = mode === 'paid';
    try {
      const e = await Challenge.create({ _id: id, playerId: me.id, who: me.p.who, sport, rounds: f.rounds, mode, posterId, status: 'card', seen: false, repeat, pct: cfg.pct, fee: paid ? cfg.fee : 0, prize: paid ? cfg.prize : 0, reward: { win: cfg.win, play: cfg.play }, open: !!cfg.showTarget, code: sealCode(s), sealed: vault.lock('challenge:' + id, s), fightId: f._id, fightVersion: f.version, picks: Array.from({ length: f.rounds }, blank), cur: 0, at: Date.now(), day: today, coins: 0, net: vault.tagIp(String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim()) });
      await Fight.updateOne({ _id: f._id }, { $inc: { uses: 1 } }); note('deal', `${R.SPORTS[sport].name} ${paid ? 'simulated paid' : 'free'} challenge entered. ${cfg.pct}% needed. Target sealed as ${s && sealCode(s)}`, me.p.who, id);
      return { entry: publicEntry(e.toObject()), resumed: false };
    } catch (e) { await freeSlot(me.id, id); throw e; }
  }
  async function own(req) { const me = await playerFor(req), e = await Challenge.findOne({ _id: String(req.params.id), playerId: me.id }).lean(); if (!e || e.status === 'void') throw err(404, 'NO_ENTRY', 'That challenge could not be found.'); return { me, e }; }
  async function lock(req) {
    const { me, e } = await own(req);
    if (e.status !== 'card') { note('refused', 'A second submission was refused', me.p.who, e._id); throw err(409, 'ALREADY_ENTERED', 'This challenge already has a locked card. The second copy was refused.', { entry: publicEntry(e) }); }
    const { card, error } = R.readCard(e.sport, req.body?.picks, e.rounds); if (error) throw err(400, 'BAD_CARD', error);
    const cid = 'card:' + e._id, refuse = async () => { note('refused', 'A second submission was refused', me.p.who, e._id); for (let i = 0; i < 40; i++) { const q = await Challenge.findById(e._id).lean(); if (q.status !== 'card') throw err(409, 'ALREADY_ENTERED', 'This challenge already has a locked card. The second copy was refused.', { entry: publicEntry(q) }); await new Promise(r => setTimeout(r, 75)); } throw err(409, 'BUSY', 'Your card is being checked. Please try again in a moment.'); };
    if (!await claim(cid, e._id)) { const c = await Claim.findById(cid).lean(); if (c && Date.now() - c.at < 20000) await refuse(); await Claim.deleteOne({ _id: cid, at: c?.at }); if (!await claim(cid, e._id)) await refuse(); } // a claim older than 20 seconds was interrupted
    if ((await Challenge.findById(e._id).select('status').lean()).status !== 'card') await refuse();
    let s; try { s = secret(e); } catch (x) { s = null; }
    const now = Date.now(), one = s && R.scoreCard(e.sport, s.off, card), two = s && R.recheck(e.sport, s.off, card), okSeal = s && sealCode(s) === e.code && s.fightId === e.fightId && s.x === JSON.stringify(s.off) && s.target === R.targetAt(s.max, s.pct) && s.pct === e.pct;
    if (!okSeal || one.total !== two || one.total > s.max) {
      await Challenge.updateOne({ _id: e._id, status: 'card' }, { $set: { status: 'held', picks: card, lockedAt: now } }); note('alert', okSeal ? 'Two score calculations disagreed. The result was held.' : 'A sealed target did not match its code. The result was held.', me.p.who, e._id);
      throw err(409, 'HELD', 'We are double-checking this challenge. Your card is safe.');
    }
    const win = one.total >= s.target, set = { status: 'done', picks: card, lockedAt: now, doneAt: now, score: one.total, sum: one.sum, target: s.target, max: s.max, win, coins: e.reward.play + (win ? e.reward.win : 0) };
    await Challenge.updateOne({ _id: e._id, status: 'card' }, { $set: set });
    note('score', `Scored ${one.total} against ${s.target}: ${win ? 'win' : 'loss'}. Checked twice. ${set.coins} demo FM COINS`, me.p.who, e._id);
    return { entry: publicEntry({ ...e, ...set }) };
  }

  /* ---------- leaderboards: names and scores only, never a fight ---------- */
  const since = per => { const t = Date.now(); if (per !== 'day' && per !== 'week') return null; const L = []; for (let i = 0; i < (per === 'day' ? 1 : 7); i++) L.push(dayKey(t - i * 864e5)); return L; };
  async function board({ mode, per, sport }) {
    const q = { status: 'done', mode: mode === 'paid' ? 'paid' : 'free' }, d = since(per); if (d) q.day = { $in: d }; if (R.isSport(sport)) q.sport = sport;
    if (per === 'high') return { high: (await Challenge.find(q).sort({ score: -1 }).limit(15).lean()).map(e => ({ who: e.who, pid: e.playerId, sport: e.sport, score: e.score, at: e.doneAt })) };
    const G = await Challenge.aggregate([{ $match: { ...q, win: true } }, { $group: { _id: '$playerId', w: { $sum: 1 } } }]), wins = new Map(G.map(x => [x._id, x.w]));
    const A = await Challenge.aggregate([{ $match: q }, { $group: { _id: '$playerId', n: { $sum: 1 }, pts: { $sum: '$score' } } }, { $sort: { pts: -1 } }, { $limit: 100 }]), who = new Map((await Player.find({ _id: { $in: A.map(x => x._id) } }).select('who').lean()).map(p => [p._id, p.who]));
    const best = await Promise.all(A.map(x => Challenge.findOne({ ...q, playerId: x._id }).sort({ score: -1 }).select('score').lean()));
    return { rows: A.map((x, i) => ({ who: who.get(x._id) || 'Player', pid: x._id, n: x.n, w: wins.get(x._id) || 0, pts: x.pts, high: best[i]?.score || 0 })).sort((a, b) => b.pts - a.pts || b.w - a.w).map((r, i) => ({ ...r, rank: i + 1 })) };
  }
  const hideIds = (b, id) => { const f = ({ pid, ...r }) => ({ ...r, me: pid === id }); return b.high ? { high: b.high.map(f) } : { rows: b.rows.map(f) }; };

  /* ---------- web addresses ---------- */
  const base = '/api/instant-play', json = fn => async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    try { res.json(await fn(req, res)); } catch (e) { if (!e.status) console.error('Instant Play error:', e.message); res.status(e.status || 500).json({ code: e.code && e.status ? e.code : 'SERVER', message: e.status ? e.message : 'Something went wrong. Your challenge is saved, so please try again.', ...(e.extra || {}) }); }
  };
  const maybe = (req, res, next) => { const h = String(req.headers.authorization || ''); return h.length > 20 ? verifyToken(req, { sendStatus: () => next(), status: () => ({ json: () => next() }) }, next) : next(); };
  /* PRIVATE UNTIL LAUNCH. Every address below needs a signed-in, verified account on the tester list: the owner's own
     addresses and player account plus INSTANT_PLAY_TESTERS (emails or account ids separated by commas). Only INSTANT_PLAY_PUBLIC=on, set after the owner
     approves the launch, opens it to customers. The owner pages keep their administrator sign-in.
     Pictures cannot send a sign-in, so an uploaded poster opens only with the private code (v) in the address a tester receives. */
  const allowed = new Set([...testers, ...String(process.env.INSTANT_PLAY_TESTERS || '').split(/[\s,;]+/)].map(x => String(x || '').trim().toLowerCase()).filter(Boolean));
  const refuse = (res, status, code, message) => res.status(status).set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).json({ code, message });
  const testersOnly = (req, res, next) => {
    if (live || process.env.INSTANT_PLAY_PUBLIC === 'on' || /^\/admin(\/|$)/i.test(req.path) || (req.method === 'GET' && /^\/posters\/[^/]+$/i.test(req.path))) return next();
    if (!req.headers.authorization) return refuse(res, 401, 'SIGN_IN', 'Please sign in to continue.');
    return verifyToken(req, res, () => requirePlayer(req, res, async () => {
      try {
        const id = String(req.user?.id || req.user?._id || ''), user = mongoose.isValidObjectId(id) ? await User.findById(id).select('email verified').lean() : null;
        if (user?.verified === true && (allowed.has(id.toLowerCase()) || allowed.has(String(user.email || '').trim().toLowerCase()))) return next();
        return refuse(res, 403, 'TESTERS_ONLY', 'FM INSTANT PLAY is in private testing and is not open yet.');
      } catch (e) { console.error('Instant Play tester check failed:', e.message); return refuse(res, 503, 'SERVER', 'Something went wrong. Please try again.'); }
    }));
  };
  app.use(base, testersOnly);
  const play = [rateLimit({ windowMs: 60000, max: Number(process.env.INSTANT_PLAY_RATE || 60), keyPrefix: 'ip-play', keyBy: 'caller' }), verifyToken, requirePlayer];
  app.get(base + '/state', maybe, json(async req => {
    const { cfg, order, sponsors } = await config(), L = await fightsNow('', cfg.pct), W = await waiting(L), pub = clone(cfg); delete pub.staff; delete pub.restAfter;
    let me = null; if (req.user?.id && (!req.user.scope || req.user.scope === 'player')) try { const m = await playerFor(req); const E = await mine(m.id); me = await myState(m, cfg, E); const seen = new Set(E.filter(e => e.status !== 'void').map(e => e.fightId)); me.left = Object.fromEntries(Object.keys(R.SPORTS).map(k => [k, L.filter(x => x.f.sport === k && !seen.has(x.f._id)).length])); } catch (e) { if (e.status !== 401) throw e; }
    const recent = (await Challenge.find({ status: 'done' }).sort({ doneAt: -1 }).limit(6).lean()).map(e => ({ who: e.who, sport: e.sport, score: e.score, pct: e.pct, win: e.win, at: e.doneAt }));
    return { realMoney: REAL_MONEY, cfg: pub, order, sponsors, posters: [...L.map(x => poster(x.f)), ...W].filter(f => cfg.sports[f.sport]), typical: typical(L), recent, me };
  }));
  app.get(base + '/leaderboard', maybe, json(async req => hideIds(await board({ mode: String(req.query.mode), per: String(req.query.per), sport: String(req.query.sport) }), String(req.user?.id || ''))));
  app.get(base + '/posters/:id', async (req, res) => { try { const p = await Poster.findById(String(req.params.id)).lean(); if (!p || (!live && process.env.INSTANT_PLAY_PUBLIC !== 'on' && (!p.v || String(req.query.v || '') !== p.v))) return res.sendStatus(404); res.set({ 'Content-Type': p.type, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }); return res.send(Buffer.from(p.body.buffer || p.body)); } catch (e) { return res.sendStatus(500); } });
  app.post(base + '/offer', ...play, json(async req => {
    const { cfg } = await config(), sport = String(req.body?.sport || ''); checkOpen(cfg, sport); const me = await playerFor(req), { max, repeat } = await holdChecked(me, sport, cut(req.body?.posterId, 60) || null, 'free', cfg);
    return { pct: cfg.pct, fee: cfg.fee, prize: cfg.prize, reward: { win: cfg.win, play: cfg.play }, repeat, ...(cfg.showTarget ? { target: R.targetAt(max, cfg.pct) } : {}) };
  }));
  app.post(base + '/challenges', ...play, json(start));
  app.put(base + '/challenges/:id/draft', ...play, json(async req => {
    const { e } = await own(req), k = R.SPORTS[e.sport].stats.length, P = req.body?.picks; if (e.status !== 'card') throw err(409, 'ALREADY_ENTERED', 'This card is already locked.');
    const okv = v => v === '' || (Number.isInteger(v) && v >= 0 && v <= 999); if (!Array.isArray(P) || P.length !== e.rounds || !P.every(p => p && [p.a, p.b].every(s => Array.isArray(s) && s.length === k && s.every(okv)) && ['', 'A', 'B'].includes(p.w) && ['', ...(R.isWr(e.sport) ? R.CARD_ENDS : ['A', 'B'])].includes(p.f) && (p.t === undefined || ['', ...R.TIMES].includes(p.t)))) throw err(400, 'BAD_DRAFT', 'That card could not be saved.');
    await Challenge.updateOne({ _id: e._id, status: 'card' }, { $set: { picks: P.map(p => ({ a: p.a, b: p.b, w: p.w, f: p.f, ...(R.isWr(e.sport) ? { t: p.t || '' } : {}) })), cur: Math.max(0, Math.min(e.rounds - 1, Number(req.body.cur) | 0)) } }); return { ok: true };
  }));
  app.post(base + '/challenges/:id/lock', ...play, json(lock));
  app.post(base + '/challenges/:id/finish', ...play, json(async req => { const { me, e } = await own(req); if (e.status !== 'done') throw err(409, 'NOT_DONE', 'Submit your card first.'); await Challenge.updateOne({ _id: e._id }, { $set: { seen: true } }); await freeSlot(me.id, e._id); return { ok: true }; }));
  app.post(base + '/topup', ...play, json(async req => { const me = await playerFor(req); if (me.p.topups >= 200) throw err(429, 'LIMIT', 'That is enough pretend money for testing.'); await Player.updateOne({ _id: me.id }, { $inc: { topups: 1 } }); return { ok: true }; }));

  /* ---------- owner back office ---------- */
  const admin = [verifyAdminToken], boss = req => cut(req.admin?.email, 80) || 'Owner';
  const ownerFight = f => ({ ...f, ...photos(f._id), id: f._id, _id: undefined, enc: undefined, off: f.enc ? official(f) : null });
  const usedBy = L => { const m = {}; L.forEach(e => { if (e.net) (m[e.net] ||= {})[e.who + '|' + e.playerId] = 1; }); return Object.values(m).map(Object.keys).filter(x => x.length > 1).map(x => x.map(y => y.split('|')[0])); };
  app.get(base + '/admin/state', ...admin, json(async () => {
    await follow();
    const c = await config(), F = await Fight.find().sort({ at: 1 }).lean(), E = await Challenge.find().sort({ at: -1 }).limit(2000).lean(), log = await Log.find().sort({ at: -1 }).limit(200).lean();
    const mine = new Map(F.map(f => [f._id, f])), pics = [...reg.show].map(([id, d]) => { const x = shows(id), f = mine.get(id); return { id, a: d.a, b: d.b, sport: d.sport, ready: !!(f && f.regOk && f.on), own: !!f?.image, choice: art.pick.get(id) || 'auto', how: x.how, why: x.why, pa: x.pa, pb: x.pb, rp: x.rp, wide: x.wide, bk: x.bk, style: d.style, poster: !!d.rp }; });
    return { ...c, art: pics, fights: F.map(ownerFight), log, shared: usedBy(E.slice(0, 500)), rows: E.map(e => ({ id: e._id, who: e.who, pid: e.playerId, sport: e.sport, mode: e.mode, status: e.status, seen: e.seen, fee: e.fee, prize: e.prize, at: e.doneAt || e.at, pct: e.pct, code: e.code, coins: e.coins || 0, fightId: e.fightId, ...(e.status === 'done' ? { score: e.score, target: e.target, max: e.max, win: e.win, picks: e.picks } : {}) })) };
  }));
  app.use(base + '/admin', (req, res, next) => { if (req.method !== 'GET') { clear(); res.on('finish', clear); } next(); });
  app.put(base + '/admin/config', ...admin, json(async req => {
    const { cfg } = await config(), b = req.body || {}, n = clone(cfg), said = [], whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi, money = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100000;
    const rule = { open: 'b', freeOn: 'b', paidOn: 'b', showTarget: 'b', pct: v => whole(v, 10, 100), win: v => whole(v, 0, 100000), play: v => whole(v, 0, 100000), max: v => whole(v, 0, 1000), minFree: v => whole(v, 0, 1000), restAfter: v => whole(v, 0, 100000), fee: v => money(v) && v > 0, prize: v => v === null || money(v), staff: v => typeof v === 'string' && v.length <= 2000 };
    for (const [k, v] of Object.entries(b.cfg || {})) {
      if (k === 'rev') continue;
      if (k === 'sports') { for (const [s, on] of Object.entries(v || {})) { if (!R.isSport(s) || typeof on !== 'boolean') throw err(400, 'BAD_SETTING', 'That sport setting is not valid.'); if (n.sports[s] !== on) { n.sports[s] = on; said.push(`${R.SPORTS[s].name} is now ${on ? 'on' : 'off'}`); } } continue; }
      if (!rule[k]) throw err(400, 'BAD_SETTING', 'That setting does not exist.'); if (!(rule[k] === 'b' ? typeof v === 'boolean' : rule[k](v))) throw err(400, 'BAD_SETTING', 'That value is not allowed.');
      if (n[k] !== v) { n[k] = v; said.push(`${{ pct: 'winning threshold', fee: 'simulated entry fee', prize: 'simulated prize', staff: 'staff list', restAfter: 'rest a fight after' }[k] || k} is now ${k === 'staff' ? 'updated' : v ?? 'not decided'}`); }
    }
    const set = { data: n }; if ('order' in b) { if (b.order !== null && (!Array.isArray(b.order) || b.order.length > 5000 || b.order.some(x => typeof x !== 'string'))) throw err(400, 'BAD_SETTING', 'That order is not valid.'); set.order = b.order; } if (typeof b.sponsors === 'boolean') set.sponsors = b.sponsors;
    await Config.updateOne({ _id: 'main' }, { $set: set }, { upsert: true }); for (const t of said) note('owner', 'Setting changed: ' + t, boss(req)); return { cfg: n };
  }));
  const text = { a: 34, b: 34, date: 24, venue: 48, ia: 90, ib: 90 };
  async function change(f, p, who) {
    const set = {}, said = [];
    for (const k in text) if (k in p) { const v = cut(p[k], text[k]); if ((k === 'a' || k === 'b') && !v) throw err(400, 'BAD_FIGHT', 'Both fighters need a name.'); set[k] = v; }
    for (const k of ['on', 'feat', 'broken']) if (typeof p[k] === 'boolean') { set[k] = p[k]; if (k === 'on') said.push(p[k] ? 'turned on' : 'turned off'); }
    if ('style' in p) set.style = Math.abs(Number(p.style) | 0) % 24; if ('video' in p) set.video = p.video === 'unavailable' ? 'unavailable' : 'simulation';
    if ('vurl' in p && f.src !== 'registry') { if (p.vurl && !/^https:\/\/[^\s"<>]{4,300}$/.test(p.vurl)) throw err(400, 'BAD_LINK', 'Video links must start with https://'); set.vurl = p.vurl || ''; }
    if ('image' in p) {
      if (!p.image) { set.image = ''; await Poster.deleteOne({ _id: f._id }); }
      else if (p.image === 'registry') { if (!f.regImage) throw err(400, 'BAD_IMG', 'The registry has no poster for this fight.'); set.image = f.regImage; }
      else if (String(p.image).startsWith('data:')) { const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(p.image), body = m && Buffer.from(m[2], 'base64'); const sig = body && (body.slice(0, 3).toString('hex') === 'ffd8ff' || body.slice(1, 4).toString() === 'PNG' || body.slice(8, 12).toString() === 'WEBP'); if (!sig || body.length > 900000) throw err(400, 'BAD_IMG', 'Use a JPEG, PNG or WebP image under 900 KB.'); const v = sha(body).slice(0, 10); await Poster.updateOne({ _id: f._id }, { $set: { type: m[1], body, v } }, { upsert: true }); set.image = `${base}/posters/${encodeURIComponent(f._id)}?v=${v}`; }
      else if (p.image !== f.image) throw err(400, 'BAD_IMG', 'That image cannot be used.');
      if ('image' in set) { set.broken = false; said.push(set.image ? 'poster replaced' : 'poster removed'); }
    }
    /* how the animated fighters look, and the moments that make the animation follow the real fight; neither touches scoring */
    if ('women' in p) set.women = typeof p.women === 'boolean' ? p.women : null;
    if ('look' in p) { const ok = v => typeof v === 'string' && /^[a-z0-9]{1,12}$/.test(v); set.look = Array.isArray(p.look) && p.look.length === 2 && p.look.every(x => x && ['tone', 'hair', 'build', 'trunk'].every(k => ok(x[k]))) ? p.look.map(({ tone, hair, build, trunk }) => ({ tone, hair, build, trunk })) : null; }
    if ('moves' in p) { const L = p.moves || [], KIND = ['knock', 'clinch', 'press', 'flurry', 'takedown', 'up', 'slam', 'run', 'leap', 'near', 'hold']; if (!Array.isArray(L) || L.length > 400 || !L.every(m => m && Number.isInteger(m.r) && m.r >= 1 && m.r <= f.rounds && Number.isInteger(m.t) && m.t >= 0 && m.t <= 1500 && KIND.includes(m.k) && [0, 1].includes(m.s))) throw err(400, 'BAD_MOVES', 'That list of moments is not valid.'); set.moves = L.map(({ r, t, k, s }) => ({ r, t, k, s })); said.push(`${L.length} fight ${L.length === 1 ? 'moment' : 'moments'} marked`); }
    let off = f.enc ? official(f) : null, sport = f.sport, rounds = f.rounds, scores = false;
    if ('sport' in p && p.sport !== f.sport) { if (!R.isSport(p.sport)) throw err(400, 'BAD_SPORT', 'Unknown sport.'); sport = set.sport = p.sport; scores = true; said.push('sport changed to ' + R.SPORTS[sport].name); }
    if (p.off && JSON.stringify(p.off) !== JSON.stringify(off)) { off = clone(p.off); scores = true; said.push('official scores edited'); }
    if (scores) { set.enc = vault.lock('fight:' + f._id, off); set.version = (f.version || 1) + 1; set.ver = false; set.status = 'scored'; said.push('it needs approval again'); }
    else if ('ver' in p) { set.ver = !!p.ver; said.push(p.ver ? 'scores marked as checked' : 'scores marked as not checked'); }
    if (p.status === 'approved' && !scores && f.status !== 'approved') { const bad = R.officialErrors(sport, off, rounds); if (bad.length) throw err(400, 'BAD_SCORES', bad[0]); wrongRounds(sport, rounds); set.status = 'approved'; if (!('on' in p)) set.on = true; said.push('approved'); }
    if (Object.keys(set).length) await Fight.updateOne({ _id: f._id }, { $set: set }); if (said.length) note('owner', `${f.a} vs ${f.b}: ${said.join(', ')}`, who); return ownerFight({ ...f, ...set });
  }
  /* The owner's choice of picture for any fight on display. Automatic, both cutouts, the registry's fight poster, or the drawn artwork. */
  app.put(base + '/admin/art/:id', ...admin, json(async req => {
    const id = String(req.params.id), choice = String(req.body?.art || ''), d = reg.show.get(id); if (!d) throw err(404, 'NO_FIGHT', 'That fight could not be found.'); if (!A.CHOICES.includes(choice)) throw err(400, 'BAD_ART', 'Please choose one of the four pictures.');
    if (choice === 'auto') await ArtPick.deleteOne({ _id: id }); else await ArtPick.updateOne({ _id: id }, { $set: { art: choice } }, { upsert: true }); art.pick.set(id, choice); const x = shows(id); note('owner', `${d.a} vs ${d.b}: picture set to ${{ auto: 'automatic', cut: 'fighter cutouts', poster: 'registry poster', drawn: 'drawn artwork' }[choice]}`, boss(req)); return { how: x.how, why: x.why };
  }));
  app.patch(base + '/admin/fights/:id', ...admin, json(async req => { const f = await Fight.findById(String(req.params.id)).lean(); if (!f) throw err(404, 'NO_FIGHT', 'That fight could not be found.'); return { fight: await change(f, req.body || {}, boss(req)) }; }));
  app.post(base + '/admin/fights', ...admin, json(async req => {
    const p = req.body || {}, sport = String(p.sport), rounds = Number(p.rounds); if (!R.isSport(sport) || !cut(p.a, 34) || !cut(p.b, 34)) throw err(400, 'BAD_FIGHT', 'A sport and both fighters are needed.'); const bad = R.officialErrors(sport, p.off, rounds); if (bad.length) throw err(400, 'BAD_SCORES', bad[0]); wrongRounds(sport, rounds);
    const id = 'own-' + crypto.randomBytes(6).toString('hex'), f = { _id: id, src: 'owner', sport, a: cut(p.a, 34), b: cut(p.b, 34), date: cut(p.date, 24), venue: cut(p.venue, 48), rounds, on: true, status: 'scored', ver: false, sample: true, video: 'simulation', vurl: '', style: Math.abs(Number(p.style) | 0) % 24, image: '', regImage: '', enc: vault.lock('fight:' + id, p.off), version: 1, uses: 0, at: Date.now() };
    await Fight.create(f); note('owner', `${f.a} vs ${f.b} added. Waiting for approval`, boss(req)); return { fight: p.image ? await change(f, { image: p.image }, boss(req)) : ownerFight(f) };
  }));
  /* Reads the existing registry and copies chosen fights. The registry record itself is never changed. */
  app.post(base + '/admin/registry', ...admin, json(async req => {
    const rows = await registryRows(), pick = Array.isArray(req.body?.add) ? new Set(req.body.add.map(String)) : null, have = new Map((await Fight.find({ src: 'registry' }).lean()).map(f => [f._id, f])), out = []; let added = 0;
    for (const m of rows) {
      const x = fromRegistry(m); if (!x.f) { out.push({ id: x.id, name: x.name, state: 'blocked', why: x.why }); continue; } const id = 'reg-' + x.id, old = have.get(id), same = old && JSON.stringify(official(old)) === JSON.stringify(x.off); let state = !old ? 'new' : same ? 'have' : 'differs';
      if (pick?.has(x.id) && state === 'new') { await Fight.create({ _id: id, src: 'registry', ...x.f, on: true, status: 'scored', ver: false, sample: false, video: 'simulation', image: '', enc: vault.lock('fight:' + id, x.off), version: 1, uses: 0, at: Date.now() }); state = 'have'; added++; }
      if (pick?.has(x.id) && state === 'differs') { await change(old, { off: x.off }, boss(req)); state = 'have'; added++; }
      out.push({ id: x.id, name: x.name, sport: x.f.sport, rounds: x.f.rounds, state, poster: !!x.f.regImage });
    }
    if (added) note('owner', `${added} registry ${added === 1 ? 'fight' : 'fights'} copied for approval`, boss(req)); return { rows: out, added };
  }));
  app.post(base + '/admin/challenges/:id/void', ...admin, json(async req => {
    const e = await Challenge.findById(String(req.params.id)).lean(); if (!e) throw err(404, 'NO_ENTRY', 'That challenge could not be found.'); if (e.status === 'void') return { ok: true };
    await Challenge.updateOne({ _id: e._id }, { $set: { status: 'void', coins: 0 } }); await freeSlot(e.playerId, e._id); note('owner', `Challenge canceled${e.fee ? `. The simulated $${e.fee} entry was returned` : ''}`, boss(req), e._id); return { ok: true };
  }));
  console.log('FM INSTANT PLAY is on' + (box === 'instantplaytest_' ? ' for private testing' : live ? ' for the public' : '') + '. Real money: off, with no payment code.');
  return { Fight, Player, Challenge, Config, Log, vault, fightsNow };
};
