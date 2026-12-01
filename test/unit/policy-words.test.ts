// Gate M second review (XAIBO-PROD-686): policy values (canonical JSON from the service) in plain words for the approval sheet and the native consent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { policyWords } from '../../src/shared/policy-words.ts';

test('policyWords: numbers and strings as is, lists joined, objects as key value pairs, empty as none; no braces, brackets or JSON quotes', () => {
  assert.equal(policyWords('1'), '1');
  assert.equal(policyWords('"pr-only"'), 'pr-only');
  assert.equal(policyWords('true'), 'true');
  assert.equal(policyWords('null'), 'none');
  assert.equal(policyWords('{"lines":50,"files":5}'), 'lines 50, files 5');
  assert.equal(policyWords('[]'), 'none');
  assert.equal(policyWords('{}'), 'none');
  assert.equal(policyWords('["claude-code","codex"]'), 'claude-code, codex');
  assert.equal(policyWords('[{"executable":"npm","args":["test"],"cwd":".","timeoutSec":600}]'), '(executable npm, args test, cwd ., timeoutSec 600)');
  assert.equal(policyWords('{"turns":40,"limits":{"a":1}}'), 'turns 40, limits (a 1)');
  assert.equal(policyWords('not json'), 'not json', 'never throws');
  for (const v of ['{"a":{"b":[1,{"c":"d"}]}}', '[[1,2],[3]]']) assert.doesNotMatch(policyWords(v), /[{}[\]"]/, v);
});

test('GM-8 review: a string that is not a plain token is quoted, so values never blur into structure or into none', () => {
  assert.equal(policyWords('["src/a, src/b"]'), '"src/a, src/b"', 'one path with a comma is not two paths');
  assert.notEqual(policyWords('["src/a, src/b"]'), policyWords('["src/a","src/b"]'));
  assert.equal(policyWords('["none"]'), '"none"', 'the word none is not an empty list');
  assert.equal(policyWords('[""]'), '""');
  assert.match(policyWords('{"args":["test), (executable rm"]}'), /^args "test\), \(executable rm"$/);
  assert.equal(policyWords('"pr-only"'), 'pr-only', 'plain tokens stay bare');
});
