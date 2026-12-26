'use strict';

/* Keeps the website running through a temporary database outage, on a host that pauses the server between visits.
   Express is not modified, and nothing here is driven by a background timer: a visit starts the recovery.

   createDatabase()   owns the one connection.
     .open()          one shared attempt. Everybody who arrives while it is running waits for the same attempt.
     .gate()          middleware. Before a handler starts it makes sure the connection is really alive. If it is not, the
                      request waits for the shared attempt, for a limited time. When the connection is back the handler runs
                      once. If it is not back in time the visitor gets a clear 503 and the handler never runs.
   asyncRoute()       wraps one route handler that has no error handling of its own: the error is logged and answers that
                      one request.
   watched()          the same for background work that has nobody to answer.
   handleUnexpected() what no handler caught. A lost database connection is logged and recovered from. Anything else is a
                      real bug: it is logged, requests already running (a checkout, an entry) may finish, then the process
                      restarts clean. It is not hidden.

   Nothing here repeats a request, a query or a transaction, so an entry, a payment or a score is never submitted again. */

const CONNECTION_ERRORS = new Set([
  'MongooseServerSelectionError', 'MongoServerSelectionError', 'MongoNetworkError', 'MongoNetworkTimeoutError',
  'MongoNotConnectedError', 'MongoTopologyClosedError', 'MongoPoolClearedError', 'MongoPoolClosedError',
  'MongoWaitQueueTimeoutError', 'PoolClearedOnNetworkError', 'MongoServerClosedError',
]);
// The database is up but changing its primary server, or shutting down.
const FAILOVER_CODES = new Set([91, 189, 10107, 11600, 11602, 13435, 13436]);

const CONNECTION_OPTIONS = {
  serverSelectionTimeoutMS: 15000, // one attempt; the driver's own limit is 30 seconds
  connectTimeoutMS: 7000, // give up on a silent connection early enough to try another one
  maxIdleTimeMS: 10000, // connections that slept through a pause are replaced, not reused
};

function isConnectionError(error) {
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 5; e = e.cause, depth += 1) {
    if (CONNECTION_ERRORS.has(e.name) || (/^Mongo/.test(e.name || '') && FAILOVER_CODES.has(e.code))) return true;
    if (e.name === 'MongooseError' && /buffering timed out|initial connection/i.test(e.message || '')) return true;
  }
  return false;
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// Settles with the work, or with false after ms. It never rejects.
function within(work, ms) {
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, ms, false); });
  return Promise.race([work.catch(() => false), limit]).finally(() => clearTimeout(timer));
}

function sendUnavailable(res) {
  res.set({ 'Retry-After': '10', 'Cache-Control': 'no-store' }).status(503).json({
    ok: false, code: 'DATABASE_UNAVAILABLE',
    message: 'We could not reach the database just now. Please check your account before trying again.',
  });
}

function createDatabase(mongoose, uri, options = {}, {
  maxWaitMs = 15000, // longest wait for a visitor; long enough for a hosted database to switch to its standby
  checkAfterMs = 10000, // a connection nobody has confirmed for this long is checked before it is used
  checkLimitMs = 4000,
  maxChecks = 3, // unfinished checks at one time, so checks that get no answer cannot pile up
  retryPauseMs = 250,
  log = console,
} = {}) {
  const { connection } = mongoose;
  let attempt = null;
  let confirmedAt = 0;
  let connectedOnce = false;
  let failures = 0;
  let checks = 0;

  const isReady = () => connection.readyState === 1 && Date.now() - confirmedAt < checkAfterMs;

  async function reach() {
    if (!connectedOnce) {
      // While a first connection is still being made, connect() returns at once. asPromise() waits for that one.
      if (connection.readyState === 2) await connection.asPromise();
      else await mongoose.connect(uri, { ...options, ...CONNECTION_OPTIONS });
      connectedOnce = true;
      return true;
    }
    // Reads and changes nothing. It makes the driver look for the database now, and drops connections that have died.
    if (checks >= maxChecks) return false;
    checks += 1;
    // A late answer still counts: whoever is waiting sees it at once.
    const check = connection.db.admin().command({ ping: 1 }).then(() => { confirmedAt = Date.now(); return true; });
    check.catch(() => {}).then(() => { checks -= 1; });
    return within(check, checkLimitMs);
  }

  function open() {
    if (!attempt) {
      attempt = reach().then((ok) => {
        if (!ok) throw Object.assign(new Error('No answer'), { name: 'DatabaseCheckTimeout' });
        if (failures) log.log(`MongoDB connected after ${failures} failed attempt(s).`);
        failures = 0;
        confirmedAt = Date.now();
        return true;
      }).catch((error) => {
        failures += 1;
        // The error text can hold the database address, so only its name is logged.
        log.error(`MongoDB connection attempt ${failures} failed (${error?.name || 'Error'}). The next request tries again.`);
        return false;
      }).finally(() => { attempt = null; });
    }
    return attempt;
  }

  async function ready(isGone) {
    const deadline = Date.now() + maxWaitMs;
    while (!isReady()) {
      const left = deadline - Date.now();
      if (left <= 0 || isGone()) return false;
      if (!await within(open(), left)) await pause(Math.max(0, Math.min(retryPauseMs, deadline - Date.now())));
    }
    return true;
  }

  function gate({ skip = [] } = {}) {
    const skipped = new Set(skip);
    return (req, res, next) => {
      if (req.method === 'OPTIONS') return next();
      if (isReady()) return next();
      if (skipped.has(req.path)) { open(); return next(); }
      ready(() => res.destroyed).then((ok) => {
        if (res.destroyed) return; // the visitor has gone: do not start their request behind their back
        if (ok) setImmediate(next); else sendUnavailable(res);
      });
      return undefined;
    };
  }

  return { open, gate, isReady };
}

const asyncRoute = (handler) => async (req, res, next) => {
  try { return await handler(req, res, next); } catch (error) {
    console.error(`Request failed: ${req.method} ${req.path}`, error);
    if (res.headersSent) return res.writableEnded ? undefined : res.end();
    if (isConnectionError(error)) return sendUnavailable(res);
    return res.status(500).json({ ok: false, message: 'Something went wrong. Please check your account before trying again.' });
  }
};

const watched = (label, work) => async (...args) => {
  try { return await work(...args); } catch (error) { return console.error(`${label} failed:`, error); }
};

function handleUnexpected({ target = process, finishWithinMs = 10000, log = console } = {}) {
  let running = 0;
  let stopping = false;
  const leave = () => target.exit(1);
  target.on('unhandledRejection', (error) => {
    if (isConnectionError(error)) { log.error(`Database connection lost in background work (${error.name}).`); return; }
    log.error('Unexpected error. Finishing the requests already running, then restarting:', error);
    if (stopping) return;
    stopping = true;
    if (!running) leave(); else setTimeout(leave, finishWithinMs);
  });
  return (_req, res, next) => {
    if (stopping) return sendUnavailable(res);
    running += 1;
    res.once('close', () => { running -= 1; if (stopping && !running) leave(); });
    return next();
  };
}

module.exports = { createDatabase, asyncRoute, watched, handleUnexpected, isConnectionError };
