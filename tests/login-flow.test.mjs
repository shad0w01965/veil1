import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { getRedirectUrl, login } from '../public/js/auth.js';
import { verifyJwt } from '../src/authentication.js';
import { handleFetchRequest } from '../src/workerFetch.js';

function createDatabase(sqlite) {
  function prepare(sql) {
    return {
      params: [], sql,
      bind(...params) { this.params = params; return this; },
      async all() { return { results: sqlite.prepare(this.sql).all(...this.params) }; },
    };
  }
  return {
    prepare,
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

test('administrator login on an empty database creates the account and a usable session', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const env = { TEMP_MAIL_DB: createDatabase(sqlite), ADMIN_PASSWORD: 'test-password', JWT_TOKEN: 'test-session-key' };
  const submit = (password) => handleFetchRequest(new Request('http://localhost/api/login', {
    method: 'POST', body: JSON.stringify({ username: 'admin', password }),
  }), env);
  try {
    const first = await submit(env.ADMIN_PASSWORD);
    assert.equal(first.status, 200);
    assert.equal((await first.json()).role, 'admin');
    const cookie = first.headers.get('Set-Cookie').split(';')[0];
    const identity = await verifyJwt(env.JWT_TOKEN, cookie);
    assert.ok(identity.userId > 0);
    sqlite.prepare('UPDATE users SET name = ? WHERE id = ?').run('Custom name', identity.userId);

    const second = await submit(env.ADMIN_PASSWORD);
    const nextCookie = second.headers.get('Set-Cookie').split(';')[0];
    assert.equal((await verifyJwt(env.JWT_TOKEN, nextCookie)).userId, identity.userId);
    const session = await handleFetchRequest(new Request('http://localhost/api/session', { headers: { Cookie: nextCookie } }), env);
    assert.equal(session.status, 200);
    assert.equal((await session.json()).name, 'Custom name');
    assert.equal((await submit('wrong')).status, 401);
  } finally {
    sqlite.close();
  }
});

test('login returns a role redirect without fetching the session again', async (t) => {
  let role;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method]);
    return Response.json({ success: true, role });
  });
  for (const [backendRole, page] of Object.entries({ admin: '/admin.html', user: '/user.html', mailbox: '/mailbox.html' })) {
    role = backendRole;
    const result = await login('test', 'example');
    assert.equal(result.success, true);
    assert.equal(getRedirectUrl(result.user), page);
  }
  assert.deepEqual(calls, Array(3).fill(['/api/login', 'POST']));
});

test('a stalled login returns a retryable error after 15 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const result = login('test', 'example');
  t.mock.timers.tick(15000);
  assert.deepEqual(await result, { success: false, error: '登录请求超时，请重试' });
});
