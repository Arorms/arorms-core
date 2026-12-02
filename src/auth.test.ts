import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ErrorResponse, User } from 'oidc-client-ts'
import {
  EXPIRING_SKEW_SECONDS,
  clearSessionAndRedirectToLogin,
  getUserManager,
  isTerminalAuthError,
  needsRefresh,
  resetUserManager,
} from './auth.ts'
import { configureCore } from './config.ts'

const profile = { sub: 'test', iss: 'https://auth.test', aud: 'test', exp: 0, iat: 0 }

const makeUser = (expiresInSeconds: number): User =>
  new User({
    access_token: 'token',
    token_type: 'Bearer',
    scope: 'openid',
    expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
    profile,
  })

test('needsRefresh is false for null and for a token with no expiry', () => {
  assert.equal(needsRefresh(null), false)
  assert.equal(needsRefresh(new User({ access_token: 't', token_type: 'Bearer', scope: 'openid', profile })), false)
})

test('needsRefresh turns true inside the skew window but not before it', () => {
  assert.equal(needsRefresh(makeUser(EXPIRING_SKEW_SECONDS * 4)), false)
  assert.equal(needsRefresh(makeUser(EXPIRING_SKEW_SECONDS - 10)), true)
  assert.equal(needsRefresh(makeUser(-30)), true)
})

test('terminal errors are recognised by error code only', () => {
  assert.equal(isTerminalAuthError(new ErrorResponse({ error: 'invalid_grant' })), true)
  assert.equal(isTerminalAuthError(new ErrorResponse({ error: 'temporarily_unavailable' })), false)
  assert.equal(isTerminalAuthError(new Error('invalid_grant')), false)
  assert.equal(isTerminalAuthError(null), false)
})

/** Minimal browser for the OIDC manager: an in-memory localStorage plus a redirect spy. */
function installFakeBrowser(pathname: string) {
  const entries = new Map<string, string>()
  const redirected: string[] = []
  const storage = {
    get length() {
      return entries.size
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, String(value))
    },
    removeItem: (key: string) => {
      entries.delete(key)
    },
    clear: () => {
      entries.clear()
    },
  }
  ;(globalThis as unknown as { window: unknown }).window = {
    localStorage: storage,
    location: {
      origin: 'https://app.test',
      pathname,
      assign: (url: string) => {
        redirected.push(url)
      },
    },
  }
  configureCore({ namespace: 'test', oidc: { authority: 'https://auth.test', clientId: 'test-client' } })
  resetUserManager()
  return { redirected }
}

function restoreBrowser(): void {
  delete (globalThis as { window?: unknown }).window
  resetUserManager()
}

test('session cleanup drops the persisted user so the login page cannot restore it', async () => {
  installFakeBrowser('/dashboard')
  try {
    await getUserManager().storeUser(makeUser(300))
    assert.ok(await getUserManager().getUser())

    await clearSessionAndRedirectToLogin()

    assert.equal(await getUserManager().getUser(), null)
  } finally {
    // Cancel oidc-client-ts's expiry timers so the test process can exit.
    await getUserManager().removeUser()
    restoreBrowser()
  }
})

test('session cleanup redirects to the configured login route', async () => {
  const { redirected } = installFakeBrowser('/dashboard')
  try {
    await getUserManager().storeUser(makeUser(300))

    await clearSessionAndRedirectToLogin()

    assert.deepEqual(redirected, ['/login'])
  } finally {
    await getUserManager().removeUser()
    restoreBrowser()
  }
})
