import { formatActionRateLimitMessage } from '../../utils/rateLimit.ts';
import { displayUsername, usernameProblemFromReason } from '../../utils/username.ts';

export interface UpdateUsernameResponse {
  authenticated: true;
  contractId: string;
  keyId: string;
  username: string;
  changed: boolean;
}

export class UsernameUpdateError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly reason?: string;

  constructor(message: string, extra: { status?: number; code?: string; reason?: string } = {}) {
    super(message);
    this.name = 'UsernameUpdateError';
    this.status = extra.status;
    this.code = extra.code;
    this.reason = extra.reason;
  }
}

const DEFAULT_API_URL = typeof import.meta.env !== 'undefined' ? (import.meta.env.PUBLIC_API_URL ?? '') : '';

export async function updateUsername(
  username: string,
  options: {
    expectedContractId?: string;
    expectedKeyId?: string;
    apiUrl?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<UpdateUsernameResponse> {
  const apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchImpl(`${apiUrl}/account/username`, {
      method: 'PATCH',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username,
        ...(options.expectedContractId ? { expectedContractId: options.expectedContractId } : {}),
        ...(options.expectedKeyId ? { expectedKeyId: options.expectedKeyId } : {}),
      }),
    });
  } catch {
    throw new UsernameUpdateError("Couldn't save your display name. Try again.");
  }

  let body: Record<string, unknown> | null = null;
  try {
    const parsed = await response.json();
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
  } catch {
    body = null;
  }

  if (response.ok) {
    const confirmed = displayUsername(body?.username);
    const contractId = typeof body?.contractId === 'string' ? body.contractId : '';
    const keyId = typeof body?.keyId === 'string' ? body.keyId : '';
    if (!confirmed || !contractId || !keyId) {
      throw new UsernameUpdateError("Couldn't save your display name. Try again.", { status: response.status });
    }
    return {
      authenticated: true,
      contractId,
      keyId,
      username: confirmed,
      changed: Boolean(body?.changed),
    };
  }

  const code = typeof body?.code === 'string' ? body.code : undefined;
  const reason = typeof body?.reason === 'string' ? body.reason : undefined;
  const status = response.status;

  if (status === 400 && (code === 'INVALID_USERNAME' || reason)) {
    throw new UsernameUpdateError(usernameProblemFromReason(reason), { status, code, reason });
  }
  if (status === 401) {
    throw new UsernameUpdateError('Your session expired. Sign in again to update your display name.', { status, code });
  }
  if (status === 403) {
    throw new UsernameUpdateError("This account can't be updated right now.", { status, code });
  }
  if (status === 409 && code === 'SESSION_MISMATCH') {
    throw new UsernameUpdateError('Your account session changed. Refreshing…', { status, code });
  }
  if (status === 429) {
    throw new UsernameUpdateError(
      formatActionRateLimitMessage(
        'You changed your name too many times.',
        response.headers.get('Retry-After'),
        'You changed your name recently. Try again shortly.',
      ),
      { status, code },
    );
  }
  throw new UsernameUpdateError("Couldn't save your display name. Try again.", { status, code, reason });
}
