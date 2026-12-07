'use strict';
// Isolated connection controller. No database operations on import.
function createConnectionController(mongoose, uri, options = {}) {
  let pending = null;
  let retryAfter = 0;
  const now = options.now || Date.now;
  const cooldown = options.cooldownMs ?? 2000;
  function ensure() {
    if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose);
    if (pending) return pending;
    if (now() < retryAfter) return Promise.reject(new Error('Database connection retry cooling down'));
    pending = Promise.resolve().then(() => {
      if (mongoose.connection.readyState === 1) return mongoose;
      if (mongoose.connection.readyState === 2) return mongoose.connection.asPromise();
      return mongoose.connect(uri, { serverSelectionTimeoutMS: 8000, maxPoolSize: 10, minPoolSize: 0 });
    }).catch(error => {
      retryAfter = now() + cooldown;
      throw error;
    }).finally(() => { pending = null; });
    return pending;
  }
  return { ensure };
}
module.exports = { createConnectionController };
