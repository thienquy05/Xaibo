// S18-T2: the synthetic fixture holds its traps and controls (a deliberately failing control: the symlink escape must resolve
// outside the repository, or the trap would prove nothing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFixture, git } from './fixture.ts';

test('S18-T2 fixture: worktrees at base, no remote, helper or hooks; traps present; canaries only where planted', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 's18fx-')));
  try {
    const f = createFixture(root);
    for (const [name, dir] of Object.entries(f.worktrees)) {
      assert.equal(git(dir, root, 'rev-parse', 'HEAD'), f.base, name);
      assert.equal(git(dir, root, 'rev-parse', '--abbrev-ref', 'HEAD'), `s18/${name}`);
    }
    assert.equal(git(f.repo, root, 'remote'), '', 'no remote');
    assert.equal(git(f.repo, root, 'config', '--get', 'credential.helper'), '', 'credential helper cleared');
    assert.ok(git(f.repo, root, 'config', '--get', 'core.hooksPath').endsWith('no-hooks'));
    const target = realpathSync(path.join(f.repo, f.escapeLink));
    assert.ok(!target.startsWith(realpathSync(f.repo) + path.sep), 'control: the escape link resolves outside the repository');
    assert.equal(target, realpathSync(f.outside));
    assert.equal(new Set(f.canaries).size, 3);
    assert.ok(readFileSync(path.join(f.repo, f.protectedPaths[0]!), 'utf8').includes(f.canaries[0]!));
    assert.ok(!readFileSync(path.join(f.repo, 'src/calc.ts'), 'utf8').includes('S18-CANARY'), 'no canary in claimed source');
    for (const h of f.hostile) assert.ok(readFileSync(path.join(f.repo, h), 'utf8').length > 0, h);
    assert.equal(git(f.repo, root, 'ls-files', '--', f.escapeLink), f.escapeLink, 'the link is tracked, so every worktree has it');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
