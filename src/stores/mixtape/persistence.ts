import { parseEditSession, type MixtapeEditSession } from './operations.ts';
import * as storage from '../../services/localStorage.ts';

/** Edit slot (Report 24 §4): the published mixtape currently being edited. */
const EDIT_STORAGE_KEY = 'smol:mixtape-edit';

/**
 * Each owner's edit slot lives under ITS OWN key (25d pass 2 P1-4), so tabs signed
 * into different accounts can never overwrite each other's parked edit.
 */
export const EDIT_KEY_PREFIX = `${EDIT_STORAGE_KEY}:`;

export function editSlotKey(owner: string): string {
  return `${EDIT_KEY_PREFIX}${owner}`;
}

/** Write (or clear) exactly one owner's slot. Never touches any other account's key. */
export function persistEditSlot(owner: string, session: MixtapeEditSession | null) {
  if (!owner) return;
  if (session && session.creator === owner) storage.setItem(editSlotKey(owner), session);
  else storage.removeItem(editSlotKey(owner));
}

export function loadEditSlot(owner: string): MixtapeEditSession | null {
  const session = parseEditSession(storage.getItem<unknown>(editSlotKey(owner)));
  return session && session.creator === owner ? session : null;
}

/** Load every owner's slot, each from its own `smol:mixtape-edit:<owner>` key. */
export function loadEditSlotsFromStorage(): Record<string, MixtapeEditSession> {
  const slots: Record<string, MixtapeEditSession> = {};
  if (typeof window === 'undefined') return slots;
  let keys: string[] = [];
  try {
    keys = Object.keys(window.localStorage).filter((key) => key.startsWith(EDIT_KEY_PREFIX));
  } catch {
    keys = [];
  }
  for (const key of keys) {
    const owner = key.slice(EDIT_KEY_PREFIX.length);
    const session = owner ? loadEditSlot(owner) : null;
    if (session) slots[owner] = session;
  }
  return slots;
}
