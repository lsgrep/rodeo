import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCallback, safeNext } from '../src/cloud/callback.ts';

test('sign-in only returns to paths on this site', () => {
  assert.equal(safeNext('/dashboard'), '/dashboard');
  assert.equal(safeNext('/dashboard?tab=devices'), '/dashboard?tab=devices');
  for (const unsafe of [null, '', 'dashboard', '//evil.example', '/\t/evil.example', '/\n/evil.example', '/\\evil.example', 'https://evil.example/', 'javascript:alert(1)']) {
    assert.equal(safeNext(unsafe), '/dashboard', String(unsafe));
  }
});

test('the callback reads the PKCE code or the provider error', () => {
  assert.deepEqual(readCallback('?code=abc123', ''), { kind: 'code', code: 'abc123' });
  assert.deepEqual(
    readCallback('?error=access_denied&error_description=The+user+denied+access', ''),
    { kind: 'error', message: 'The user denied access' }
  );
  assert.deepEqual(
    readCallback('', '#error=server_error&error_description=Unable+to+exchange+external+code'),
    { kind: 'error', message: 'Unable to exchange external code' }
  );
  assert.deepEqual(readCallback('?error=access_denied', ''), { kind: 'error', message: 'access_denied' });
  assert.deepEqual(readCallback('', ''), { kind: 'none' });
});
