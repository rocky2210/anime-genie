const TTL = 60 * 60 * 1000;
const STORE = "user-lists";
let database;

function openDatabase() {
  database ??= new Promise((resolve) => {
    try {
      // Use the installed version so existing list caches remain readable.
      const request = indexedDB.open("anime-genie");
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, { keyPath: "key" });
        store.createIndex("scope", "scope");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return database;
}

async function storedRecords(scope) {
  const db = await openDatabase();
  if (!db) return [];
  return new Promise((resolve) => {
    const request = db.transaction(STORE).objectStore(STORE).index("scope").getAll(scope);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve([]);
  }).catch(() => []);
}

async function changeRecords(change) {
  const db = await openDatabase();
  if (!db) return;
  return new Promise((resolve) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.oncomplete = transaction.onabort = transaction.onerror = resolve;
    change(transaction.objectStore(STORE));
  }).catch(() => {});
}

export function createUserCache(scope) {
  const records = new Map();
  const pending = new Map();
  const listeners = new Set();
  let expiryTimer;
  const keyFor = (id, part) => String(id) + ":" + part;

  function update() {
    clearTimeout(expiryTimer);
    const now = Date.now();
    const expired = [];
    let nextExpiry = Infinity;
    for (const [key, record] of records) {
      if (record.expires <= now) {
        records.delete(key);
        expired.push(record.key);
      } else {
        nextExpiry = Math.min(nextExpiry, record.expires);
      }
    }
    if (expired.length) {
      void changeRecords((store) => {
        for (const key of expired) {
          const request = store.get(key);
          request.onsuccess = () => {
            if (request.result?.expires <= now) store.delete(key);
          };
        }
      });
    }
    if (Number.isFinite(nextExpiry)) expiryTimer = setTimeout(update, nextExpiry - now);
    for (const listener of listeners) listener();
  }

  let initialized;
  function ready() {
    initialized ??= storedRecords(scope).then((saved) => {
      for (const record of saved) records.set(keyFor(record.user.id, record.part), record);
      update();
    });
    return initialized;
  }

  function recent() {
    const users = new Map();
    const now = Date.now();
    for (const record of records.values()) {
      if (record.expires <= now) continue;
      const id = String(record.user.id);
      const previous = users.get(id);
      if (!previous || previous.expires < record.expires) users.set(id, record);
    }
    return [...users.values()]
      .sort((a, b) => b.expires - a.expires)
      .map(({ user }) => user);
  }

  return {
    recent,
    subscribe(listener) {
      listeners.add(listener);
      listener();
      void ready();
      return () => listeners.delete(listener);
    },
    async findByName(name) {
      await ready();
      const normalized = name.trim().toLowerCase();
      return recent().find((user) => user.name.toLowerCase() === normalized);
    },
    async load(user, part, fetchData, refresh = false) {
      await ready();
      const id = String(user.id);
      const key = keyFor(id, part);
      const cached = records.get(key);
      if (!refresh && cached?.expires > Date.now()) return cached.data;
      if (pending.has(key)) return pending.get(key).operation;

      const request = { id };
      request.operation = Promise.resolve().then(fetchData).then(async (data) => {
        if (pending.get(key) === request) {
          const record = {
            key: [scope, id, part],
            scope, user, part, data, expires: Date.now() + TTL,
          };
          records.set(key, record);
          await changeRecords((store) => store.put(record));
          update();
        }
        return data;
      }).finally(() => {
        if (pending.get(key) === request) pending.delete(key);
      });
      pending.set(key, request);
      return request.operation;
    },
    async remove(user) {
      await ready();
      const id = String(user.id);
      for (const [key, request] of pending) {
        if (request.id === id) pending.delete(key);
      }
      for (const [key, record] of records) {
        if (String(record.user.id) !== id) continue;
        records.delete(key);
      }
      update();
      await changeRecords((store) => {
        const keys = IDBKeyRange.bound([scope, id, ""], [scope, id, "\uffff"]);
        store.delete(keys);
      });
    },
  };
}

export function mountRecentUsers(root, cache, { onOpen, onRemove } = {}) {
  if (!root) return () => {};

  function render() {
    const users = cache.recent();
    root.hidden = users.length === 0;
    root.replaceChildren();
    for (const user of users) {
      const pill = document.createElement("div");
      pill.className = "recent-user-pill";

      const open = document.createElement("button");
      open.type = "button";
      open.textContent = user.name;
      open.addEventListener("click", () => onOpen?.(user));

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "recent-user-remove";
      remove.textContent = "\u00d7";
      remove.setAttribute("aria-label", "Remove saved data for " + user.name);
      remove.addEventListener("click", () => {
        onRemove?.(user);
        void cache.remove(user);
      });

      pill.append(open, remove);
      root.append(pill);
    }
  }

  return cache.subscribe(render);
}
