const MAX_RETRY_DELAY_MS = 10_000

export function authRetryDelay(attempt) {
  const safeAttempt = Number.isInteger(attempt) && attempt > 0 ? attempt : 0
  return Math.min(1_000 * (2 ** safeAttempt), MAX_RETRY_DELAY_MS)
}

export function isUnauthorized(error) {
  return error?.response?.status === 401
}

export async function loadAuthState({ token, getAuthMode, getMe }) {
  const mode = await getAuthMode()
  const { multi_user: multiUser } = mode

  if (typeof multiUser !== 'boolean') {
    throw new Error('Invalid authentication mode response')
  }

  if (mode.setup_required != null && typeof mode.setup_required !== 'boolean') {
    throw new Error('Invalid authentication setup response')
  }
  if (mode.setup_required === true) {
    return { user: null, multiUser: true, modeLocked: true, clearSession: true, clearToken: true,
      setupRequired: true, setupUsername: typeof mode.setup_username === 'string' ? mode.setup_username : 'admin' }
  }

  if (!token) {
    return {
      user: null,
      multiUser: true,
      modeLocked: true,
      clearSession: false,
      clearToken: false,
    }
  }

  try {
    const user = await getMe({
      withoutToken: false,
      preserveSession: true,
    })
    if (user?.role !== 'admin') {
      return {
        user: null,
        multiUser: true,
        modeLocked: true,
        clearSession: true,
        clearToken: true,
      }
    }
    return {
      user,
      multiUser: true,
      modeLocked: true,
      clearSession: false,
      clearToken: false,
    }
  } catch (error) {
    // An expired token is a resolved multi-user state, not a connectivity
    // problem. Network and server failures must bubble up so the caller can
    // retry without destroying an otherwise valid session.
    if (isUnauthorized(error)) {
      return {
        user: null,
        multiUser: true,
        modeLocked: true,
        clearSession: true,
        clearToken: true,
      }
    }
    throw error
  }
}
