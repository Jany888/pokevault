import { describe, expect, it, vi } from 'vitest'
import { authRetryDelay, loadAuthState } from './authBootstrap'

describe('loadAuthState', () => {
  it('requires first-run setup and clears a leftover session without authenticating it', async () => {
    const getMe = vi.fn()
    await expect(loadAuthState({ token: 'old-install-token', getMe,
      getAuthMode: vi.fn().mockResolvedValue({ multi_user: true, setup_required: true, setup_username: 'owner' }),
    })).resolves.toMatchObject({ setupRequired: true, setupUsername: 'owner', user: null, clearToken: true, clearSession: true })
    expect(getMe).not.toHaveBeenCalled()
  })

  it('retries malformed setup discovery instead of exposing the application', async () => {
    await expect(loadAuthState({ token: null, getMe: vi.fn(),
      getAuthMode: vi.fn().mockResolvedValue({ multi_user: true, setup_required: 'true' }),
    })).rejects.toThrow('Invalid authentication setup response')
  })

  it('never automatically authenticates a guest, even with a legacy single-user response', async () => {
    const getMe = vi.fn()

    await expect(loadAuthState({
      token: null,
      getAuthMode: vi.fn().mockResolvedValue({ multi_user: false, locked: false }),
      getMe,
    })).resolves.toEqual({
      user: null,
      multiUser: true,
      modeLocked: true,
      clearSession: false,
      clearToken: false,
    })
    expect(getMe).not.toHaveBeenCalled()
  })

  it('resolves multi-user mode without requesting a user when no token exists', async () => {
    const getMe = vi.fn()

    await expect(loadAuthState({
      token: null,
      getAuthMode: vi.fn().mockResolvedValue({ multi_user: true, locked: true }),
      getMe,
    })).resolves.toEqual({
      user: null,
      multiUser: true,
      modeLocked: true,
      clearSession: false,
      clearToken: false,
    })
    expect(getMe).not.toHaveBeenCalled()
  })

  it('rejects a leftover non-admin session', async () => {
    await expect(loadAuthState({
      token: 'leftover-token',
      getAuthMode: vi.fn().mockResolvedValue({ multi_user: false, locked: false }),
      getMe: vi.fn().mockResolvedValue({ id: 2, username: 'trainer', role: 'trainer' }),
    })).resolves.toMatchObject({
      user: null,
      multiUser: true,
      clearSession: true,
      clearToken: true,
    })
  })

  it('loads the administrator when a valid token exists', async () => {
    const getMe = vi.fn().mockResolvedValue({ id: 1, username: 'admin', role: 'admin' })

    await expect(loadAuthState({
      token: 'valid-token',
      getAuthMode: vi.fn().mockResolvedValue({ multi_user: true, locked: false }),
      getMe,
    })).resolves.toMatchObject({
      user: { id: 1, username: 'admin', role: 'admin' },
      multiUser: true,
      clearSession: false,
      clearToken: false,
    })
    expect(getMe).toHaveBeenCalledWith({ withoutToken: false, preserveSession: true })
  })

  it('treats an expired token as a resolved login state', async () => {
    await expect(loadAuthState({
      token: 'expired-token',
      getAuthMode: vi.fn().mockResolvedValue({ multi_user: true, locked: false }),
      getMe: vi.fn().mockRejectedValue({ response: { status: 401 } }),
    })).resolves.toEqual({
      user: null,
      multiUser: true,
      modeLocked: true,
      clearSession: true,
      clearToken: true,
    })
  })

  it('keeps connectivity failures retryable instead of resolving a login state', async () => {
    const networkError = new Error('Network Error')

    await expect(loadAuthState({
      token: null,
      getAuthMode: vi.fn().mockRejectedValue(networkError),
      getMe: vi.fn(),
    })).rejects.toBe(networkError)

    await expect(loadAuthState({
      token: 'valid-token',
      getAuthMode: vi.fn().mockResolvedValue({ multi_user: true, locked: false }),
      getMe: vi.fn().mockRejectedValue(networkError),
    })).rejects.toBe(networkError)
  })

  it.each([
    {},
    { multi_user: null },
    { multi_user: 'false' },
  ])('rejects an invalid authentication mode response: %j', async mode => {
    const getMe = vi.fn()

    await expect(loadAuthState({
      token: null,
      getAuthMode: vi.fn().mockResolvedValue(mode),
      getMe,
    })).rejects.toThrow('Invalid authentication mode response')
    expect(getMe).not.toHaveBeenCalled()
  })
})

describe('authRetryDelay', () => {
  it('backs off retries and caps the delay', () => {
    expect([0, 1, 2, 3, 4, 10].map(authRetryDelay)).toEqual([
      1_000, 2_000, 4_000, 8_000, 10_000, 10_000,
    ])
  })
})
