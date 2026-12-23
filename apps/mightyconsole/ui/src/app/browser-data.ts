// What this browser keeps for a person (DOC-25 §3.4.1, TSK-341): each entry's key names the account,
// so a second one in the same browser profile neither sees nor overwrites the first's. The page has
// one owner for its life, known before anything is read: another account signing in reloads the page.
// Entries without an owner are from 0.2.0 and older. Nobody knows whose they are: they are not read.
// The language is the exception (DOC-26): the sign-in page needs it, so it is the browser's.
import { LOCALE_KEY } from "@/i18n/language";

/** A principal id as a part of a key: no `:` in it, so one owner's keys never begin like another's. */
export const ownerPart = (principal: string): string => `@${encodeURIComponent(principal)}`;

let owner: string | null = null;

/** Says whose page this is, once, after `app.me` and before anything is read. */
export function setBrowserOwner(principal: string | null): void {
  owner = principal;
}

export const browserOwner = (): string | null => owner;

/** The key of the owner's entry `name` in localStorage and sessionStorage. */
export const ownKey = (principal: string, name: string): string => `mightyconsole:${ownerPart(principal)}:${name}`;

/** The owner's localStorage entry; `null` when there is none, no owner, or storage is refused. */
export function readOwn(name: string): string | null {
  if (owner === null) return null;
  try {
    return localStorage.getItem(ownKey(owner, name));
  } catch {
    return null;
  }
}

/** Keeps the owner's entry; without an owner, or in a browser that refuses, it lasts as long as the page. */
export function writeOwn(name: string, value: string): void {
  if (owner === null) return;
  try {
    localStorage.setItem(ownKey(owner, name), value);
  } catch {
    // A private window, a full or a blocked store.
  }
}

/** Forgets the owner's localStorage entries, and those older versions kept without an owner. */
export function forgetOwn(): void {
  if (owner === null) return;
  try {
    const mine = ownKey(owner, "");
    for (const key of Object.keys(localStorage)) if (key.startsWith(mine) || (key.startsWith("mightyconsole.") && key !== LOCALE_KEY)) localStorage.removeItem(key);
  } catch {
    // Blocked storage keeps nothing.
  }
}
