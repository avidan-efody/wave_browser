// Issues: #4 ids without crypto.randomUUID, #5 top-level package filter, #7 companion RC, #8 log time.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { newId } from '../src/utils/id.ts';
import { chooseCompanionRc } from '../src/rc/companionRc.ts';
import { scopeMatchesKinds } from '../src/components/HierarchyPanel/hierarchyKinds.ts';
import { DEFAULT_TIME_REGEX, matchMessageTime } from '../src/logs/time.ts';

const FIFO_TIME = String.raw`(?:@|\[|time=|^|\s)\s*(\d+(?:\.\d+)?)\s*ps`;

const scope = (name: string, scope_type: 'module' | 'package' | 'interface' | 'unknown') => ({
  path: name,
  name,
  scope_type,
  has_children: false,
  has_signals: false,
});

test('newId works when randomUUID is missing', () => {
  const original = crypto.randomUUID;
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
  try {
    const id = newId();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally {
    Object.defineProperty(crypto, 'randomUUID', { value: original, configurable: true });
  }
});

test('top-level packages stay hidden when only modules are selected', () => {
  const kinds = { modules: true, interfaces: false, packages: false };
  assert.equal(scopeMatchesKinds(scope('tb_bus', 'module'), kinds), true);
  assert.equal(scopeMatchesKinds(scope('bus_pkg', 'package'), kinds), false);
  assert.equal(scopeMatchesKinds(scope('uvm_pkg', 'module'), kinds), false);
  assert.equal(scopeMatchesKinds(scope('uvm_pkg', 'unknown'), kinds), false);
  const packagesOn = { ...kinds, packages: true };
  assert.equal(scopeMatchesKinds(scope('uvm_pkg', 'module'), packagesOn), true);
});

test('one decimal time unit is the message time', () => {
  const one = (line: string, unit = 'ps') => {
    const hit = matchMessageTime(line, DEFAULT_TIME_REGEX, unit);
    assert.equal(hit.ok, true);
    return hit.ok ? hit.time : null;
  };
  assert.equal(one('saw 1.5 ns later'), 1500);
  assert.equal(one('saw 1.5ns later'), 1500);
  assert.equal(one('saw 1.5nS later'), 1500);
  assert.equal(one('2.0us tick'), 2_000_000);
  assert.equal(one('1.0ms tick'), 1_000_000_000);
  const custom = matchMessageTime('prefix @8ns tail', String.raw`@([0-9]+)ns`, 'ps');
  assert.equal(custom.ok && custom.time, 8000);
  assert.equal(matchMessageTime('1.5  ns', DEFAULT_TIME_REGEX, 'ps').ok, false);
  assert.equal(matchMessageTime('1.5ns and 2.0us', DEFAULT_TIME_REGEX, 'ps').ok, false);
  assert.equal(matchMessageTime('@8000ps CPU opcode=ADD', DEFAULT_TIME_REGEX, 'ps').ok, false);
  const legacy = matchMessageTime('@8000ps CPU opcode=ADD', String.raw`@([0-9]+)ps`, 'ps');
  assert.equal(legacy.ok && legacy.time, 8000);
});

test('fifo story lines have one time under the rc regex', () => {
  const sim = new URL('../../example/fifo_story/sim/', import.meta.url);
  const rc = fs.readFileSync(new URL('waves.rc', sim), 'utf8');
  const flags = [...rc.matchAll(/^#--addLog\b.*-time_regex\s+(\S+)/gm)].map((match) => match[1]);
  assert.equal(flags.length, 3);
  assert.equal(new Set(flags).size, 1);
  assert.equal(flags[0], FIFO_TIME);
  const specs = [
    ['cpu_instr.log', /opcode=ADD rd/, 8000],
    ['pcie_tlp.log', /CplD/, 55000],
    ['amba_axi.log', /AXI AW/, 20000],
  ] as const;
  for (const [name, pattern, first] of specs) {
    const lines = fs.readFileSync(new URL(name, sim), 'utf8').split('\n').filter((line) => pattern.test(line));
    const times = lines.map((line) => matchMessageTime(line, FIFO_TIME, 'ps'));
    assert.ok(times.every((hit) => hit.ok));
    assert.equal(times[0].ok && times[0].time, first);
  }
  const bracket = matchMessageTime('[90000 ps] PCIE CplD', FIFO_TIME, 'ps');
  assert.equal(bracket.ok && bracket.time, 90000);
  const bare = matchMessageTime('140000ps AXI AR', FIFO_TIME, 'ps');
  assert.equal(bare.ok && bare.time, 140000);
});

test('companion rc prefers the waveform stem and reports an ambiguous directory', () => {
  const entries = [
    { name: 'notes.rc', path: '/sim/notes.rc', is_dir: false },
    { name: 'waves.rc', path: '/sim/waves.rc', is_dir: false },
    { name: 'other.txt', path: '/sim/other.txt', is_dir: false },
  ];
  assert.deepEqual(chooseCompanionRc('/sim/waves.fsdb', entries), { path: '/sim/waves.rc', error: null });
  assert.equal(chooseCompanionRc('/sim/chip.fsdb', [entries[0]]).path, '/sim/notes.rc');
  const ambiguous = chooseCompanionRc('/sim/chip.fsdb', entries);
  assert.equal(ambiguous.path, null);
  assert.match(ambiguous.error || '', /notes\.rc/);
  assert.deepEqual(chooseCompanionRc('/sim/chip.fsdb', []), { path: null, error: null });
});
