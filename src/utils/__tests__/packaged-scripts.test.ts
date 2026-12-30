import { readFileSync, existsSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

/**
 * The installer carries only the scripts named in package.json build.files. A script that calls a file nobody named works on this
 * computer and dies in the installed app: from 2026-11-15 the AdSense benchmark could not load homefeed-benchmarks-story.cjs.
 */
const ROOT = path.resolve(__dirname, '../../..');
const listed: string[] = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build.files
  .filter((file: string) => file.startsWith('scripts/'));
const NEIGHBOUR = /(?:require|import)\(\s*['"](\.\/[^'"]+)['"]\s*\)|from\s+['"](\.\/[^'"]+)['"]/g;

function neighboursOf(file: string): string[] {
  const source = readFileSync(path.join(ROOT, file), 'utf8');
  return [...source.matchAll(NEIGHBOUR)].map((match) => {
    const target = path.posix.join(path.posix.dirname(file), match[1] || match[2]);
    return [target, `${target}.js`, `${target}.cjs`, `${target}.mjs`, `${target}.json`].find((name) => /\.\w+$/.test(name) && existsSync(path.join(ROOT, name))) || target;
  });
}

describe('설치본에 들어가는 스크립트', () => {
  it('부르는 옆 파일도 모두 설치본 목록에 있다', () => {
    const missing = listed.filter((file) => /\.[cm]?js$/.test(file))
      .flatMap((file) => neighboursOf(file).filter((target) => !listed.includes(target)).map((target) => `${file} → ${target}`));
    expect(missing).toEqual([]);
  });
});
