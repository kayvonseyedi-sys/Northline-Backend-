const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Starts the app on a random free port, using a fresh, isolated SQLite file
 * so tests never touch real data or interfere with each other. Call this at
 * the top of each test file, before importing anything that touches the db.
 */
function setupTestEnv(dbName) {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-secret-do-not-use-in-production';
  process.env.FRONTEND_ORIGIN = 'http://localhost:3000';
  process.env.DB_PATH = path.join(os.tmpdir(), `northline-test-${dbName}-${Date.now()}.db`);
  // Deliberately no ANTHROPIC_API_KEY / RESEND_API_KEY — tests mock those calls instead.
}

async function startServer() {
  const app = require('../server');
  return new Promise(resolve => {
    const server = app.listen(0, () => {
      const port = server.address().port;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}/api` });
    });
  });
}

function extractCookie(res) {
  const raw = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()[0]
    : res.headers.get('set-cookie');
  return raw ? raw.split(';')[0] : null;
}

function cleanupDb() {
  try { fs.unlinkSync(process.env.DB_PATH); } catch (e) {}
  try { fs.unlinkSync(process.env.DB_PATH + '-wal'); } catch (e) {}
  try { fs.unlinkSync(process.env.DB_PATH + '-shm'); } catch (e) {}
}

module.exports = { setupTestEnv, startServer, extractCookie, cleanupDb };
