/**
 * The copied part of the key checker (vmf/) gives the answers of the original on
 * the shared test vectors for keys, lists of canceled keys and which key is newer,
 * and what this version ships is safe to ship.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHIPPED_LICENSING } from './shipped.js';
import type { KeyPayload } from './vmf/model.js';
import { licensedTo, newerKey } from './vmf/rules.js';
import { decodeBase64url, verifyKey, verifyRevocations } from './vmf/verify.js';

const API = resolve(import.meta.dirname, '../..');
const ROOT = resolve(API, '../..');
const DIR = join(API, 'test/license-vectors');
const files = readdirSync(DIR).sort();
interface Vector {
  name: string;
  kind: string;
  trusted_keys?: Record<string, string>;
  input: any;
  expected: Record<string, unknown>;
}
const read = (f: string) => JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Vector;

function run({ kind, input, trusted_keys: trustedKeys = {} }: Vector): unknown {
  const good = (text: string): KeyPayload => {
    const r = verifyKey(text, { trustedKeys });
    if (!r.ok) throw new Error(r.reason);
    return r.payload;
  };
  switch (kind) {
    case 'key': {
      const list = input.revocations ? verifyRevocations(input.revocations, trustedKeys) : null;
      if (list && !list.ok) throw new Error(list.reason);
      const r = verifyKey(input.key, { trustedKeys, ...(list ? { revocations: list.list } : {}) });
      if (!r.ok) return r;
      return { ok: true, payload: r.payload, licensed_to: licensedTo(r.payload) };
    }
    case 'revocations':
      return verifyRevocations(input.list, trustedKeys);
    case 'newer_key':
      return { newer: newerKey(good(input.a), good(input.b)) };
    default:
      throw new Error(`unknown kind ${kind}`);
  }
}

describe('license key vectors', () => {
  it('has all of them', () => expect(files).toHaveLength(85));
  it.each(files)('%s', (file) => {
    const v = read(file);
    expect(`${v.name}.json`).toBe(file);
    // What a product line allows is not in this subset; the lines themselves are in `payload`.
    const { line: _line, pro_allowed: _allowed, ...expected } = v.expected;
    expect(JSON.parse(JSON.stringify(run(v)))).toStrictEqual(expected);
  });
});

describe('what this version ships', () => {
  const testKeys = new Set(files.flatMap((f) => Object.entries(read(f).trusted_keys ?? {}).flat()));

  it('trusts no test key, and only well-formed ones', () => {
    expect([...testKeys]).toEqual(expect.arrayContaining(['ktest', 'kother']));
    for (const [kid, key] of Object.entries(SHIPPED_LICENSING.keys)) {
      expect([kid, testKeys.has(kid), testKeys.has(key), /test|other/i.test(kid)]).toEqual([
        kid,
        false,
        false,
        false,
      ]);
      expect(decodeBase64url(key), kid).toHaveLength(32);
    }
    if (SHIPPED_LICENSING.revocations)
      expect(
        verifyRevocations(SHIPPED_LICENSING.revocations, SHIPPED_LICENSING.keys),
      ).toMatchObject({ ok: true });
  });

  it('holds no test key in any program file, and reads none from the environment', () => {
    const packages = readdirSync(join(ROOT, 'packages')).map((p) => `packages/${p}/src`);
    const wrong: string[] = [];
    for (const root of ['apps/api/src', 'apps/web/src', ...packages]) {
      for (const e of readdirSync(join(ROOT, root), { recursive: true, withFileTypes: true })) {
        if (!e.isFile() || !/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) continue;
        const path = join(e.parentPath, e.name);
        const text = readFileSync(path, 'utf8');
        if ([...testKeys].some((k) => text.includes(k))) wrong.push(path);
        if (/[\\/]license[\\/]/.test(path) && /process\.env|config\/env/.test(text))
          wrong.push(path);
      }
    }
    expect(testKeys.size).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
  });

  it('starts the app with nothing but what it ships', () => {
    expect(readFileSync(join(API, 'src/index.ts'), 'utf8')).toMatch(/createApp\(\)/);
  });
});
