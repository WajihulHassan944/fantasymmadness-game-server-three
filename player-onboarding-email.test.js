'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { welcomeEmail, verificationEmail } = require('./player-onboarding-email');
const link = 'https://fantasymmadness-game-server-three-taupe.vercel.app/verify-email?token=' + 'a'.repeat(40);
const welcome = welcomeEmail('Kelly');
assert.equal(welcome.subject, 'Welcome to FANTASY MMADNESS!');
for (const body of [welcome.html, welcome.text]) {
  assert.ok(body.includes('Hi Kelly,'));
  assert.ok(body.includes('https://www.fantasymmadness.com/instant-play'));
  assert.ok(body.includes('https://www.fantasymmadness.com/play'));
}
assert.match(welcome.html, /href="https:\/\/www\.fantasymmadness\.com\/instant-play"[^>]*>PLAY FREE NOW/);
assert.match(welcome.html, /alt="FANTASY MMADNESS logo"/);
const verify = verificationEmail('Kelly', link);
assert.ok(verify.text.includes(link));
assert.equal(verify.html.split('href="' + link + '"').length, 3);
assert.ok(!verify.html.includes('/instant-play'));
assert.ok(!verify.html.includes('PLAY FREE NOW'));
assert.match(verify.html, /VERIFY MY EMAIL/);
assert.ok(welcomeEmail(' ').html.includes('Hi there,'));
assert.ok(!welcomeEmail('<img src=x onerror=alert(1)>').html.includes('<img src=x'));
assert.ok(welcomeEmail('<img src=x>').html.includes('&lt;img src=x&gt;'));
assert.ok(verificationEmail('A & B', link + '&x="').html.includes('&amp;'));
const server = fs.readFileSync(require.resolve('./server'), 'utf8');
assert.equal((server.match(/player-onboarding-email'\)\.welcomeEmail\(/g) || []).length, 1);
assert.equal((server.match(/player-onboarding-email'\)\.verificationEmail\(/g) || []).length, 2);
console.log('Player onboarding emails: all template and integration assertions passed.');
