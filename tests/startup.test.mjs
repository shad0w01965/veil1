import assert from 'node:assert/strict';
import test from 'node:test';
import { createJwt, COOKIE_NAME } from '../src/authentication.js';
import { handleFetchRequest } from '../src/workerFetch.js';

const env = {
  JWT_TOKEN: 'startup-test',
  ADMIN_NAME: 'owner',
  ASSETS: { fetch: async () => new Response('static asset') },
};

test('entry redirects from the signed session without a database or loading page', async () => {
  for (const [identity, target] of [
    [null, '/login.html'],
    [{ role: 'mailbox' }, '/mailbox.html'],
    [{ role: 'user' }, '/user.html'],
    [{ role: 'admin', username: 'owner' }, '/admin.html'],
    [{ role: 'admin', username: 'other' }, '/user.html'],
  ]) {
    const headers = identity ? { Cookie: `${COOKIE_NAME}=${await createJwt(env.JWT_TOKEN, identity)}` } : {};
    for (const path of ['/', '/index.html?redirect=/admin.html']) {
      const response = await handleFetchRequest(new Request(`https://veil.test${path}`, { headers }), env);
      assert.equal(response.status, 302);
      assert.equal(response.headers.get('Location'), `https://veil.test${target}`);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
  }
});

test('login and its scripts are available without a D1 binding', async () => {
  for (const path of ['/login.html', '/js/auth.js']) {
    const response = await handleFetchRequest(new Request(`https://veil.test${path}`), env);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'static asset');
  }
});
