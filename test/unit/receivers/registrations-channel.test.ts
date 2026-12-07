// XAIBO-PROD-728 (V1B-T03, design review r1 #6): registrations carry a channel; a report token authenticates only the hook
// socket's report hello and an otlp token only the OTLP receiver; a stored 5-key record (before channels) reads as report;
// an unknown channel makes the file invalid (never taken for "none registered").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addRegistration, openRegistry, readRegistrations } from '../../../src/service/receivers/registrations.ts';

test('channels never cross: verify() is report-only, verifyToken() is otlp-only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xr-'));
  const rep = addRegistration(dir, { agent: 'claude', profileKey: 'p1' });
  const ot = addRegistration(dir, { agent: 'claude', profileKey: 'p1', channel: 'otlp' });
  assert.equal(rep.registration.channel, 'report');
  assert.equal(ot.registration.channel, 'otlp');
  const reg = openRegistry(dir);
  assert.equal(reg.verify(rep.registration.id, rep.token)?.id, rep.registration.id);
  assert.equal(reg.verify(ot.registration.id, ot.token), null, 'an otlp registration never opens a report hello');
  assert.equal(reg.verifyToken(ot.token)?.id, ot.registration.id);
  assert.equal(reg.verifyToken(rep.token), null, 'a report token never authenticates OTLP');
  assert.equal(reg.verifyToken('unknown'), null);
  assert.equal(reg.verifyToken(''), null);
});

test('a stored record without a channel reads as report; an unknown channel invalidates the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xr-'));
  const old = { id: '00000000-0000-4000-8000-0000000c7a01', agent: 'claude', profile_key: 'p1', token_sha256: 'a'.repeat(64), created_at: 1 };
  writeFileSync(join(dir, 'registrations.json'), JSON.stringify([old]), { mode: 0o600 });
  assert.equal(readRegistrations(dir)?.[0]?.channel, 'report');
  writeFileSync(join(dir, 'registrations.json'), JSON.stringify([{ ...old, channel: 'mcp' }]), { mode: 0o600 });
  assert.equal(readRegistrations(dir), null);
  assert.equal(openRegistry(dir).verifyToken('anything'), null);
});
