// Only these public display choices may cross Rodeo's browser origins.
export type DisplayKey = 'rodeo.theme' | 'rodeo.font' | 'rodeo.siteLanguage';

function sharedDomain() {
  const location = typeof window !== 'undefined' && window.location;
  return location && location.protocol === 'https:' &&
    /^(?:[a-z0-9-]+\.remote\.)?rdo\.run$/.test(location.hostname);
}

function cookieValue(key: DisplayKey) {
  if (!sharedDomain()) return;
  try {
    const prefix = key + '=';
    return document.cookie.split(/;\s*/).find(pair => pair.startsWith(prefix))?.slice(prefix.length);
  } catch {
    return undefined;
  }
}

export function displayPreference<T extends string>(key: DisplayKey, allowed: readonly T[]): T | undefined {
  const shared = cookieValue(key);
  if (shared && allowed.includes(shared as T)) return shared as T;
  try {
    const local = window.localStorage.getItem(key);
    return allowed.find(id => id === local);
  } catch {
    return undefined;
  }
}

export function saveDisplayPreference(key: DisplayKey, id: string, share = true) {
  let saved = false;
  try {
    if (key === 'rodeo.siteLanguage' && id === 'auto') window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, id);
    saved = true;
  } catch {
    // A browser may allow cookies while blocking storage in embedded frames.
  }
  if (share && sharedDomain()) {
    try {
      document.cookie = `${key}=${encodeURIComponent(id)}; Domain=rdo.run; Path=/; Max-Age=31536000; Secure; SameSite=Lax`;
      saved ||= cookieValue(key) === id;
    } catch {
      // Local storage still works on browsers that disallow cookies.
    }
  }
  return saved;
}
