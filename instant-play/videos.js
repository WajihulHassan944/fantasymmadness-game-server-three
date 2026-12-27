'use strict';
/* Which real fight video may be shown. No database and no network here.
   The Shadow Fight Registry holds the link (matchVideoUrl) and what was found when that link was checked (fightVideo). There is no second list of videos.
   A video is offered only when YouTube says it exists and may play on other sites, AND it comes from an official channel or the owner approved it. */
const OFFICIAL = new Map([['toprank', 'Top Rank Boxing'], ['turki', 'Turki Alalshikh'], ['premierboxingchampions', 'Premier Boxing Champions'], ['ufc', 'UFC'], ['daznboxing', 'DAZN Boxing'], ['bkfc', 'Bare Knuckle Fighting Championship'], ['nbcsports', 'NBC Sports'], ['ufcbr', 'UFC Brasil'], ['skysportsboxing', 'Sky Sports Boxing'], ['goldenboyboxing', 'Golden Boy Boxing'], ['onechampionship', 'ONE Championship'], ['hbo', 'HBO']]);
/* What YouTube answered on Dec 27, 2026 for the links already in the registry. Used only until a fight's own check has been saved. */
const FOUND = {}, seed = (found, handle, ids) => ids.split(' ').forEach(id => { FOUND[id] = { id, found, handle, channel: OFFICIAL.get(handle) || '' }; });
seed('ok', 'toprank', 'gaOTSMB6hLQ EhWFFIicO08 n6ulwILFeOQ'); seed('ok', 'turki', 'B1RMZ2PIPvs UrFK01V4bkI cG__doom5yE tpwRR6iI1sE KUDFLzBz1qo');
seed('ok', 'premierboxingchampions', 'f9f4fhm4eTA 4dTzktjYIx4 WWxQRMcKJ4w H9uUfqKSbZw -rkOp8ub2R8 stJH6XgImoU'); seed('ok', 'ufc', 'lGXQFpdtGQY qUnUCbOswE8 -Ai-Qdew9wQ 9yv28rKSYpY');
seed('ok', 'daznboxing', 'MBqra1Pmj-Q rFTFsM4yrvc squ76dgiY2w'); seed('ok', 'bkfc', 'c4TyhG8PcA0 TZG9d6iIl-Q'); seed('ok', 'nbcsports', 'M2hOakfukCk'); seed('ok', 'ufcbr', 'xlSttJ9gSlo BhmXdMDDSxI P9PFUho950g');
seed('ok', 'skysportsboxing', 'emhWtrFZA2Q'); seed('ok', 'goldenboyboxing', 'qbJzMvDJ1SU'); seed('ok', 'onechampionship', 'GbqHe1lC1BE'); seed('ok', 'hbo', 'UM0bpk6pSBw');
seed('private', '', 'YoJBn7Y6mIU S_S8j9nl4tk lMWajagFs-s pDeIK7rt5W0 G1qUazfWK8o 3JEdZ30pb84'); seed('gone', '', '05m_Y13jNUg');
seed('ok', 'other', '5n4A_0Znd50 6-FBRCUmFBQ E6g0tWKOsc8 Er6nE4yjOwA NGK4rAfO574 yKdi_7cscd0 M-Inq5r61ZY r1EEajnM6JM');
/* An official upload of the same fight, for eight registry links that cannot be used. It plays until the owner saves another link. */
const BETTER = { 'yKdi_7cscd0': 'qUnUCbOswE8', 'G1qUazfWK8o': '-Ai-Qdew9wQ', '3JEdZ30pb84': '9yv28rKSYpY', 'lMWajagFs-s': 'BhmXdMDDSxI', 'pDeIK7rt5W0': 'P9PFUho950g', 'E6g0tWKOsc8': 'GbqHe1lC1BE', '6-FBRCUmFBQ': 'n6ulwILFeOQ', '5n4A_0Znd50': 'UM0bpk6pSBw' };

/* the same link shapes the game's player accepts. Anything else is not a video that can play here. */
function idOf(link) {
  let u; try { u = new URL(String(link || '').trim()); } catch (e) { return ''; }
  const host = u.hostname.replace(/^(www|m)\./, ''), p = u.pathname.split('/').filter(Boolean); if (u.protocol !== 'https:') return '';
  const id = host === 'youtu.be' ? p[0] : ['youtube.com', 'youtube-nocookie.com'].includes(host) ? (p[0] === 'watch' ? u.searchParams.get('v') : ['embed', 'shorts', 'live'].includes(p[0]) ? p[1] : '') : '';
  return /^[\w-]{11}$/.test(id || '') ? id : '';
}
const short = id => 'https://youtu.be/' + id;
const official = handle => OFFICIAL.has(String(handle || '').toLowerCase());
/* YouTube's answer, by status number: 200 exists and may play elsewhere, 401 not on other sites, 403 private, 404 or 400 gone. Anything else says nothing. */
const FROM = { 200: 'ok', 400: 'gone', 401: 'blocked', 403: 'private', 404: 'gone' };
function read(id, a) {
  const found = FROM[a?.status]; if (!found) return null; const cut = v => String(v || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 140);
  return { id, found, title: found === 'ok' ? cut(a.title) : '', channel: found === 'ok' ? cut(a.channel) : '', handle: found === 'ok' ? (/youtube\.com\/@([\w.-]{1,60})$/.exec(String(a.url || ''))?.[1] || '').toLowerCase() : '' };
}
/* status: ready, approval, restricted, broken, missing or unchecked. Only "ready" is offered in the game. */
function status(link, check) {
  link = String(link || '').trim(); if (!link) return { status: 'missing', why: 'No video link has been added.' };
  const id = idOf(link); if (!id) return { status: 'broken', why: 'This is not a YouTube video link, so it cannot play inside the game.' };
  const c = check?.id === id && check.found ? check : FOUND[id], more = c ? { id, title: c.title || '', channel: c.channel || '', official: official(c.handle), at: c.at || null, plays: c.plays || '' } : { id };
  if (!c) return { ...more, status: 'unchecked', why: 'This link has not been checked yet.' };
  if (c.found === 'gone') return { ...more, status: 'broken', why: 'YouTube says this video was removed or never existed.' };
  if (c.found === 'private') return { ...more, status: 'broken', why: 'The person who posted this video made it private.' };
  if (c.found === 'blocked') return { ...more, status: 'restricted', why: 'The channel does not allow this video to play on other websites.' };
  if (c.plays === 'no') return { ...more, status: 'restricted', why: 'YouTube refused to play this video when it was tested.' };
  if (official(c.handle) || c.allowed === true) return { ...more, status: 'ready', approved: c.allowed === true, why: official(c.handle) ? 'Posted by an official channel.' : 'You approved this video.' };
  return { ...more, status: 'approval', why: 'This video works, but it was not posted by a channel known to be official.' };
}
/* the official upload that stands in for a link that cannot be used */
const better = (link, s) => s.status === 'ready' ? '' : BETTER[idOf(link)] ? short(BETTER[idOf(link)]) : '';
/* the link the game plays for a registry record, or nothing, which means the animation only */
function play(m) { const link = String(m?.matchVideoUrl || '').trim(), s = status(link, m?.fightVideo); return s.status === 'ready' ? link : better(link, s); }
module.exports = { idOf, read, status, better, play, official, OFFICIAL };
