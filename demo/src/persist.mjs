// Opt-in local saving of the session document in IndexedDB. Large data never goes to localStorage.

const DB_NAME = "tryapl-vnext";
const DB_VERSION = 1;
const STORE = "sessions";
const AUTOSAVE_KEY = "autosave";
const RECORD_VERSION = 1;

export class StorageProblem extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = "StorageProblem";
  }
}

function describe(error) {
  if (error?.name === "QuotaExceededError") return "Browser storage is full (quota exceeded).";
  if (error?.name === "SecurityError" || error?.name === "InvalidStateError") return "Browser storage is not available here (private mode or blocked by settings).";
  return `Browser storage failed: ${error?.message ?? error}`;
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let opening;
function open(indexedDB = globalThis.indexedDB) {
  if (!indexedDB) return Promise.reject(new StorageProblem("This browser has no IndexedDB."));
  opening ??= new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("Another tab is upgrading the database."));
  }).catch((error) => {
    opening = undefined;
    throw new StorageProblem(describe(error), error);
  });
  return opening;
}

async function transact(mode, run) {
  const db = await open();
  try {
    const tx = db.transaction(STORE, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
    });
    const result = await run(tx.objectStore(STORE));
    await done;
    return result;
  } catch (error) {
    throw error instanceof StorageProblem ? error : new StorageProblem(describe(error), error);
  }
}

export async function saveAutosave({ doc, transcript, interpreter }) {
  await transact("readwrite", (store) => request(store.put({
    version: RECORD_VERSION, savedAt: new Date().toISOString(), interpreter, doc, transcript,
  }, AUTOSAVE_KEY)));
}

export async function loadAutosave() {
  const record = await transact("readonly", (store) => request(store.get(AUTOSAVE_KEY)));
  if (!record) return null;
  if (record.version !== RECORD_VERSION) throw new StorageProblem("The saved session comes from an incompatible version of this demo.");
  return record;
}

export async function clearAutosave() {
  await transact("readwrite", (store) => request(store.delete(AUTOSAVE_KEY)));
}

export async function estimate() {
  try {
    return await navigator.storage?.estimate?.();
  } catch {
    return undefined;
  }
}
