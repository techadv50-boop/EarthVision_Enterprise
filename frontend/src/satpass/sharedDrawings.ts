import api from '../services/api';

interface SharedList<T> {
  readLocal: () => T[];
  hydrate: () => Promise<T[]>;
  store: (items: T[]) => void;
  /** Write the list now and wait until the server has it. */
  persist: (items: T[]) => Promise<void>;
}

/** Signed-in account id from the access token, or null when nobody is signed in. */
export function accountId(): string | null {
  try {
    const token = localStorage.getItem('access_token') || '';
    const body = token.split('.')[1];
    if (!body) return null;
    const padded = body.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(padded.padEnd(padded.length + ((4 - (padded.length % 4)) % 4), '='))) as {
      sub?: string | number;
    };
    return json.sub == null || json.sub === '' ? null : String(json.sub);
  } catch {
    return null;
  }
}

/** Session key that stays with this account. Another account does not read it. */
export function accountSessionKey(base: string): string {
  const id = accountId();
  return id ? `${base}.u${id}` : `${base}.anon`;
}

/** Drop SatPass session activity so the next sign-in starts clean. */
export function clearAccountSession() {
  try {
    const drop: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith('satpass.')) drop.push(key);
    }
    for (const key of drop) sessionStorage.removeItem(key);
  } catch {
    /* The next page load still reads only this account's keys. */
  }
}

function createSharedList<T>(path: string, localKey: string, parse: (value: unknown) => T[]): SharedList<T> {
  const activeKey = () => {
    const id = accountId();
    return id ? `${localKey}.u${id}` : `${localKey}.anon`;
  };
  const dirtyKey = () => `${activeKey()}.dirty`;

  let hydrated = false;
  let pending: T[] | null = null;
  let timer: number | null = null;

  const writeLocal = (items: T[]) => {
    if (!accountId()) return;
    try {
      localStorage.setItem(activeKey(), JSON.stringify(items));
    } catch {
      /* The server copy is the one the same account sees on another computer. */
    }
  };

  const readLocal = () => {
    if (!accountId()) return [];
    try {
      return parse(JSON.parse(localStorage.getItem(activeKey()) || '[]'));
    } catch {
      return [];
    }
  };

  const markDirty = () => {
    try {
      localStorage.setItem(dirtyKey(), '1');
    } catch {
      /* ignore */
    }
  };

  const clearDirty = () => {
    try {
      localStorage.removeItem(dirtyKey());
    } catch {
      /* ignore */
    }
  };

  const merge = (remote: T[], local: T[]) => {
    const out = [...remote];
    const index = new Map<string, number>();
    remote.forEach((item, i) => {
      const id = (item as { id?: string }).id;
      if (id) index.set(id, i);
    });
    for (const item of local) {
      const id = (item as { id?: string }).id;
      if (id && index.has(id)) out[index.get(id) as number] = item;
      else out.push(item);
    }
    return out;
  };

  const push = (items: T[]) => {
    writeLocal(items);
    markDirty();
    return api.put(path, items, { skipAuthRedirect: true }).then(() => {
      clearDirty();
    });
  };

  const schedule = (items: T[]) => {
    if (timer != null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      void push(items).catch(() => undefined);
    }, 400);
  };

  return {
    readLocal,
    async hydrate() {
      const local = readLocal();
      let dirty = false;
      try {
        dirty = localStorage.getItem(dirtyKey()) === '1';
      } catch {
        dirty = false;
      }
      try {
        if (dirty && !local.length) {
          clearDirty();
          dirty = false;
        }
        const { data } = await api.get(path, { skipAuthRedirect: true });
        const remote = parse(data);
        if (dirty && local.length) {
          const merged = merge(remote, local);
          await api.put(path, merged, { skipAuthRedirect: true });
          clearDirty();
          writeLocal(merged);
          hydrated = true;
          if (pending) {
            const next = pending;
            pending = null;
            schedule(next);
            return next;
          }
          return merged;
        }
        if (pending) {
          hydrated = true;
          const next = pending;
          pending = null;
          schedule(next);
          return next;
        }
        if (!remote.length && local.length) {
          hydrated = true;
          await push(local).catch(() => undefined);
          return local;
        }
        hydrated = true;
        writeLocal(remote);
        return remote;
      } catch {
        hydrated = true;
        return pending ?? local;
      }
    },
    store(items: T[]) {
      writeLocal(items);
      if (!hydrated) {
        pending = items;
        return;
      }
      schedule(items);
    },
    persist(items: T[]) {
      writeLocal(items);
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
      pending = null;
      if (!hydrated) hydrated = true;
      return push(items);
    },
  };
}

export function sharedList<T>(path: string, localKey: string, parse: (value: unknown) => T[]) {
  return createSharedList(path, localKey, parse);
}
