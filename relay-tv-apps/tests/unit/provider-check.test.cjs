const { test } = require('node:test');
const assert = require('node:assert/strict');

test('live diagnostic distinguishes auth rejection from network failure without exposing credentials', async () => {
  const { checkProvider } = await import('../../scripts/check-provider.mjs');
  const input = { url: 'https://private-provider.test/prefix/get.php?username=private-user&password=private-pass' };
  const results = [];
  results.push(await checkProvider(input, async url => {
    assert.equal(url.pathname, '/prefix/player_api.php');
    return Response.json({ user_info: { auth: 1, status: 'Active' } });
  }));
  results.push(await checkProvider(input, async () => Response.json({ user_info: { auth: 0 } })));
  results.push(await checkProvider(input, async () => { throw Object.assign(new Error('secret-url'), { cause: { code: 'ENOTFOUND' } }); }));
  assert.equal(results[0].verified, true); assert.equal(results[1].authenticated, false);
  assert.equal(results[2].failure, 'ENOTFOUND');
  assert.doesNotMatch(JSON.stringify(results), /private|secret/);
});
