import { readJson, statOrNull } from '../providers/fsutil.mjs';

/**
 * Remembers the label each JSON file of a provider gave, so a sync reads only files whose
 * size or modified time changed. A file that cannot be read (locked, half written) keeps the
 * label it last gave and is tried again on the next sync.
 */
export function labelFiles(db, provider, { full = false } = {}) {
  const known = new Map(db.prepare('SELECT path, stamp, label FROM label_files WHERE provider = ?').all(provider).map(row => [row.path, row]));
  const changed = [];
  const seen = new Set();
  let unknown = 0;
  return {
    async read(file, toLabel) {
      seen.add(file);
      const row = known.get(file);
      const stat = await statOrNull(file).catch(() => null);
      const stamp = stat && `${stat.size}:${stat.mtimeMs}`;
      if (row && row.stamp === stamp && !full) return JSON.parse(row.label);
      const data = stat && await readJson(file);
      if (data === null) {
        if (row) return JSON.parse(row.label);
        unknown += 1;
        return null;
      }
      const label = toLabel(data);
      changed.push([file, provider, stamp, JSON.stringify(label)]);
      return label;
    },
    // Files that failed before they were ever read: whose label they hold is not known.
    get unknown() {
      return unknown;
    },
    save() {
      const put = db.prepare('INSERT OR REPLACE INTO label_files(path, provider, stamp, label) VALUES (?, ?, ?, ?)');
      for (const row of changed) put.run(...row);
      const forget = db.prepare('DELETE FROM label_files WHERE path = ?');
      for (const file of known.keys()) if (!seen.has(file)) forget.run(file);
    },
  };
}
