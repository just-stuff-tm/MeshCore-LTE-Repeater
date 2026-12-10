// Parse and choose rows from firmware/index.json. No DOM, no fetch.

export function versionParts(version) {
  const nums = String(version ?? '').replace(/^v/i, '').split(/[^0-9]+/).filter(Boolean).map((n) => Number(n));
  return nums.length ? nums : [0];
}

export function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Newest first: released date, then version, then build. */
export function sortVersions(versions) {
  return [...(versions || [])].sort((a, b) => {
    const byDate = String(b.released || '').localeCompare(String(a.released || ''));
    if (byDate) return byDate;
    const byVer = compareVersions(b.version, a.version);
    if (byVer) return byVer;
    return String(b.build || '').localeCompare(String(a.build || ''));
  });
}

/** Newest stable channel, or the newest row of any channel when nothing is stable. */
export function defaultVersion(versions) {
  const sorted = sortVersions(versions);
  return sorted.find((v) => v.channel === 'stable') || sorted[0] || null;
}

export function safeHttpUrl(value) {
  try {
    const u = new URL(String(value));
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
  } catch { /* not a URL */ }
  return null;
}

/** Path relative to the firmware/ directory, safe to append to a same-origin URL. */
export function firmwareUrl(file) {
  const p = file && file.path;
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.includes('\\')) {
    throw new Error('Firmware path is missing or absolute');
  }
  const parts = p.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Firmware path is not allowed');
  }
  return `firmware/${parts.map(encodeURIComponent).join('/')}`;
}

export function fileByRole(version, role) {
  const files = (version && version.files) || [];
  return files.find((f) => f.role === role) || null;
}

export function parseIndex(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('Firmware index is not an object');
  if (doc.schema !== 1) throw new Error('Unsupported firmware index schema');
  if (!Array.isArray(doc.boards)) throw new Error('Firmware index has no boards');
  const boards = doc.boards.map((b) => {
    if (!b || typeof b.id !== 'string' || typeof b.name !== 'string' || typeof b.method !== 'string') {
      throw new Error('A board entry is missing id, name, or method');
    }
    if (!Array.isArray(b.versions)) throw new Error(`Board ${b.id} has no versions`);
    return {
      id: b.id,
      name: b.name,
      method: b.method,
      versions: sortVersions(b.versions),
    };
  });
  const out = { schema: 1, generated: doc.generated || '', boards };
  if (typeof doc.ota_pubkey === 'string' && doc.ota_pubkey) out.ota_pubkey = doc.ota_pubkey.toLowerCase();
  return out;
}

/**
 * Default OTA manifest URL. Empty unless the page itself is https, so a
 * local http preview does not hand the modem a non-https URL.
 */
export function defaultOtaUrl(location, boardId) {
  if (!location || location.protocol !== 'https:') return '';
  if (!boardId || /[^a-zA-Z0-9._-]/.test(boardId)) return '';
  return `${location.origin}/ota/${boardId}/latest.manifest`;
}
