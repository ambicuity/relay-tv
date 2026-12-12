'use strict';
// Provider account state: provider answer first, saved expiry date as the offline fallback.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(window) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell/account-status.js'), 'utf8'), { window, document: { readyState: 'complete' }, setInterval: () => 0, clearInterval() {}, Date, Promise, String, Object });
  return window.__relayAccount;
}

test('an expiry date in the past marks the account expired even when the provider cannot be reached', async () => {
  const account = load({ __relayLive: { account: { expires: Date.now() - 60_000 } }, relayShell: { provider: { account: async () => { throw new Error('offline'); } } } });
  await account.refresh(true);
  assert.equal(account.isExpired(), true);
  assert.match(account.message(), /^Your provider account expired on .+\. Renew it with your provider, then refresh the playlist\.$/);
});

test('the provider status wins: an Expired trial is reported, an Active one shows nothing', async () => {
  let answer = { status: 'Expired', trial: true, expires: Date.now() - 1000 };
  const account = load({ __relayLive: { account: { expires: Date.now() + 86_400_000 } }, relayShell: { provider: { account: async () => answer } } });
  await account.refresh(true);
  assert.equal(account.get().problem, 'expired');
  assert.match(account.message(), /^Your provider trial expired on /);
  answer = { status: 'Active', trial: true, expires: Date.now() + 86_400_000 };
  await account.refresh(true);
  assert.equal(account.message(), '');
  answer = { status: 'Banned', expires: null };
  await account.refresh(true);
  assert.match(account.message(), /account is banned/);
});
