import { claudeProvider } from './claude.mjs';
import { codexProvider } from './codex.mjs';
import { cursorProvider } from './cursor.mjs';
import { opencodeProvider } from './opencode.mjs';

/**
 * Every provider implements:
 *   id                              one of PROVIDERS
 *   discover(roots) -> source[]     source = { provider, path, kind: 'jsonl'|'sqlite'|'file', meta }
 *   labels(roots, readLabel) -> label[]  optional; titles, archive flags and parents kept outside transcripts.
 *                                   readLabel(file, data => label | null) reads a JSON file only when it changed
 *   parse(source, cursor) -> parsed see builder.mjs for the normalized shape
 *   readAttachment(source, locator) -> { mime, data: Buffer } | null
 *   currentSessionEnv               optional; env vars holding the running session's native id
 *   refFromLink(text) -> id | null  optional; native id from a provider link (codex://threads/<id>)
 */
export const PROVIDER_LIST = Object.freeze([claudeProvider, codexProvider, opencodeProvider, cursorProvider]);

const byId = new Map(PROVIDER_LIST.map(provider => [provider.id, provider]));

export function providerById(id) {
  return byId.get(id) ?? null;
}

export function currentSessionIds(env) {
  return PROVIDER_LIST.flatMap(provider => (provider.currentSessionEnv ?? []).map(name => env[name])).filter(Boolean);
}

export function refFromLink(text) {
  for (const provider of PROVIDER_LIST) {
    const id = provider.refFromLink?.(text);
    if (id) return { ref: id, provider: provider.id };
  }
  return null;
}

// `ids` may be undefined (all), or a list of provider ids; unknown ids throw so typos surface.
export function providersFor(ids) {
  if (!ids?.length) return PROVIDER_LIST;
  return ids.map(id => {
    const provider = byId.get(id);
    if (!provider) throw new Error(`Unknown provider "${id}". Known: ${[...byId.keys()].join(', ')}`);
    return provider;
  });
}
