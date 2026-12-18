import type { Example } from '../shared/semantic';

interface Profile { model: string; revision: number; examples: Example[] }
let database: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('x-lockin-personalization', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('profile');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { database = undefined; reject(request.error); };
  });
}

export async function readProfile(): Promise<Profile | undefined> {
  const db = await open();
  return await new Promise((resolve, reject) => {
    const request = db.transaction('profile').objectStore('profile').get('local');
    request.onsuccess = () => resolve(request.result as Profile | undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function writeProfile(profile: Profile): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('profile', 'readwrite');
    transaction.objectStore('profile').put(profile, 'local');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function exampleId(site: string, postId: string, text: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([site, postId, text]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (value) => value.toString(16).padStart(2, '0')).join('');
}
