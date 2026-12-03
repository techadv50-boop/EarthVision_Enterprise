import api from '../services/api';

interface SharedList<T> {
  readLocal: () => T[];
  hydrate: () => Promise<T[]>;
  store: (items: T[]) => void;
}

function createSharedList<T>(path: string, localKey: string, parse: (value: unknown) => T[]): SharedList<T> {
  const dirtyKey = `${localKey}.dirty`;
  let hydrated = false;
  let pending: T[] | null = null;
  let timer: number | null = null;

  const writeLocal = (items: T[]) => {
    try {
      localStorage.setItem(localKey, JSON.stringify(items));
    } catch {
      /* The server copy is the one other people see. */
    }
  };

  const readLocal = () => {
    try {
      return parse(JSON.parse(localStorage.getItem(localKey) || '[]'));
    } catch {
      return [];
    }
  };

  const push = (items: T[]) => {
    writeLocal(items);
    try {
      localStorage.setItem(dirtyKey, '1');
    } catch {
      /* ignore */
    }
    api
      .put(path, items)
      .then(() => {
        try {
          localStorage.removeItem(dirtyKey);
        } catch {
          /* ignore */
        }
      })
      .catch(() => undefined);
  };

  const schedule = (items: T[]) => {
    if (timer != null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      push(items);
    }, 400);
  };

  return {
    readLocal,
    async hydrate() {
      const local = readLocal();
      let dirty = false;
      try {
        dirty = localStorage.getItem(dirtyKey) === '1';
      } catch {
        dirty = false;
      }
      try {
        if (dirty) {
          await api.put(path, local);
          try {
            localStorage.removeItem(dirtyKey);
          } catch {
            /* ignore */
          }
          hydrated = true;
          if (pending) {
            const next = pending;
            pending = null;
            schedule(next);
            return next;
          }
          return local;
        }
        const { data } = await api.get(path);
        const remote = parse(data);
        if (pending) {
          hydrated = true;
          const next = pending;
          pending = null;
          schedule(next);
          return next;
        }
        if (!remote.length && local.length) {
          hydrated = true;
          push(local);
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
  };
}

export function sharedList<T>(path: string, localKey: string, parse: (value: unknown) => T[]) {
  return createSharedList(path, localKey, parse);
}
