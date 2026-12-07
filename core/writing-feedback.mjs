import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_DATA_DIR } from './memory.mjs';

export function readWritingFeedback(scene, persona) {
  const path = resolve(DEFAULT_DATA_DIR, 'style-lessons.md');
  if (!existsSync(path)) return '';
  const prefix = `- [${scene}/${persona}] `;
  return readFileSync(path, 'utf8').split(/\r?\n/)
    .filter(line => line && (!line.startsWith('- [') || line.startsWith(prefix)))
    .slice(-20).join('\n');
}
