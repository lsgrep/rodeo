import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { User } from '@supabase/auth-js';
import { loginPath, readLogin, readCallback, safeNext } from '../src/cloud/callback.ts';
import { auth, identity, signIn, signInDestination, takeNext } from '../src/cloud/supabase.ts';
import { Avatar, SignInPanel } from '../src/components/Account.tsx';

test('both sign-in options share the disclosure and policy links', () => {
  const panel = renderToStaticMarkup(React.createElement(SignInPanel, { title: 'Sign in', next: '/dashboard' }));
  assert.match(panel, /Continue with Google/);
  assert.match(panel, /Continue with GitHub/);
  assert.match(panel, /src="\/google-g.png"/);
  assert.match(panel, /Google or GitHub shares/);
  assert.match(panel, /href="\/terms\/"/);
  assert.match(panel, /href="\/privacy\/"/);
});

test('both providers use fresh PKCE and keep snapshot invitations local across retries', async (t) => {
  const client = auth();
  const start = t.mock.method(client, 'signInWithOAuth');
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    window: { location: new URL('https://rdo.run/') },
    sessionStorage: {
      setItem: (key: string, value: string) => store.set(key, value),
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key),
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'sessionStorage');
  });
  const invitation = '/dashboard#snapshot=abc%2Bxyz';
  const challenges = new Set<string>();
  for (const provider of ['google', 'github'] as const) {
    await signIn(provider, provider === 'google' ? invitation : signInDestination());
    const { data } = await start.mock.calls.at(-1)!.result!;
    const url = new URL(data.url!);
    assert.equal(url.origin + url.pathname, 'https://kmiutwomiikkibyknaui.supabase.co/auth/v1/authorize');
    assert.equal(url.searchParams.get('provider'), provider);
    assert.equal(url.searchParams.get('scopes'), provider === 'google' ? 'openid' : null);
    assert.equal(url.searchParams.get('redirect_to'), 'https://rdo.run/auth/callback');
    assert.equal(url.searchParams.get('code_challenge_method'), 's256');
    assert.ok(!url.href.includes('snapshot'));
    const challenge = url.searchParams.get('code_challenge');
    assert.ok(challenge);
    challenges.add(challenge);
    assert.equal(signInDestination(), invitation);
  }
  assert.equal(challenges.size, 2);
  assert.equal(takeNext(), invitation);
  assert.equal(takeNext(), '/dashboard');
  await signIn('google', '//outside.example');
  assert.equal(takeNext(), '/dashboard');
});

test('Google profiles use name or email and initials without an allowed avatar', () => {
  const who = identity({ email: 'alex@example.org', user_metadata: {
    name: 'Alex Lee', avatar_url: 'https://lh3.googleusercontent.com/a/123',
  } } as User);
  assert.equal(who.name, 'Alex Lee');
  assert.equal(who.handle, undefined);
  assert.match(renderToStaticMarkup(React.createElement(Avatar, { who })), />AL<\/span>/);
  assert.equal(identity({ email: 'alex@example.org', user_metadata: { full_name: '  ' } } as User).name, 'alex@example.org');
  const github = identity({ user_metadata: { user_name: 'alex', avatar_url: 'https://avatars.githubusercontent.com/u/123' } } as User);
  assert.equal(github.handle, 'alex');
  assert.match(renderToStaticMarkup(React.createElement(Avatar, { who: github })), /<img /);
});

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
  assert.deepEqual(readCallback('?error=access_denied', ''), { kind: 'error', message: 'Sign-in canceled. You can try again.' });
  assert.equal(readCallback('?code=a&code=b', '').kind, 'error');
  assert.equal(readCallback('?code=a', '#error=access_denied').kind, 'error');
  assert.deepEqual(readCallback('', ''), { kind: 'none' });
});

test('login keeps snapshot invitations and dashboard filters out of the request', () => {
  const origin = 'https://rdo.run';
  assert.equal(loginPath(new URL('/dashboard', origin)), '/login');
  const next = '/dashboard?tab=devices#snapshot=a%2Bb%26c';
  const login = new URL(loginPath(new URL(next, origin), true), origin);
  assert.equal(login.pathname + login.search, '/login');
  assert.deepEqual(readLogin(login), { next, expired: true, snapshot: true });
});

test('login accepts local return paths and rejects external destinations and auth loops', () => {
  const login = (next: string) => readLogin({ search: '?next=' + encodeURIComponent(next), hash: '' });
  assert.equal(login('/docs/?a=b#intro').next, '/docs/?a=b#intro');
  for (const path of ['//example.org', 'https://example.org', '/login?next=/', '/a/../login/', '/auth/callback?code=x']) {
    assert.equal(login(path).next, '/dashboard');
  }
});
