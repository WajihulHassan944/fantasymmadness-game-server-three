'use strict';
/* Locks fight answers before they are stored. A copied database shows scrambled text, not results. */
const crypto = require('crypto');
module.exports = function makeVault(hex) {
  if (!/^[0-9a-f]{64}$/i.test(String(hex || ''))) throw new Error('INSTANT_PLAY_KEY must be 64 hexadecimal characters.');
  const key = Buffer.from(hex, 'hex');
  return {
    lock(owner, value) {
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from(String(owner)));
      const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]); return [iv, c.getAuthTag(), body].map(x => x.toString('base64')).join('.');
    },
    /* The owner id is part of the lock, so an answer cannot be moved to another record. */
    open(owner, text) {
      const [iv, tag, body] = String(text).split('.').map(x => Buffer.from(x, 'base64')), d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAAD(Buffer.from(String(owner))); d.setAuthTag(tag);
      return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString('utf8'));
    },
    tagIp: ip => crypto.createHmac('sha256', key).update(String(ip)).digest('hex').slice(0, 12),
  };
};
