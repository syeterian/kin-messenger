// Bridge to the native Android app (window.KinNative is injected by the app's WebView).
// Everything degrades gracefully in a normal browser.
import { useEffect, useRef } from 'react';

const N = typeof window !== 'undefined' ? window.KinNative : undefined;

// ---------- Back button: a stack of "go back one step" handlers ----------
const backStack = [];
/** While `active`, the phone's Back button runs `fn` (most recently opened screen wins). */
export function useBackHandler(active, fn) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return undefined;
    const h = () => ref.current();
    backStack.push(h);
    return () => { const i = backStack.lastIndexOf(h); if (i >= 0) backStack.splice(i, 1); };
  }, [active]);
}
export function runBack() {
  const h = backStack[backStack.length - 1];
  if (!h) return false;
  h();
  return true;
}

export const isNative = !!N;

if (isNative) {
  document.documentElement.classList.add('native');
  // no browser context menus anywhere except text fields
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('input, textarea')) e.preventDefault();
  });
}

const call = (fn, ...a) => { try { return N?.[fn]?.(...a); } catch (e) { console.warn('native', fn, e); return undefined; } };

/** 'granted' | 'denied' | 'default' | 'unsupported' */
export function notificationStatus() {
  if (isNative) return call('notificationStatus') || 'default';
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

/** Ask the app for notification permission; resolves to the new status. */
export function requestNativeNotifications() {
  return new Promise((resolve) => {
    const done = (e) => { window.removeEventListener('kin:notifications', done); resolve(e.detail); };
    window.addEventListener('kin:notifications', done);
    call('requestNotifications');
    setTimeout(() => done({ detail: notificationStatus() }), 30000);
  });
}

export const sessionChanged = (loggedIn) => call('sessionChanged', !!loggedIn);
export const setNativeTheme = (dark) => call('setTheme', !!dark);

/** Save a blob to the phone's Downloads (native) or trigger a browser download. */
export async function saveBlob(blob, name) {
  if (isNative) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const ok = call('saveFile', btoa(s), name, blob.type || 'application/octet-stream');
    return ok !== false;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return true;
}

export async function saveUrl(url, name) {
  return saveBlob(await fetch(url).then((r) => r.blob()), name);
}
