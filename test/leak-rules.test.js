import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_PATH_LEAK_PATTERNS, buildLeakRules, leakPatternsFromEnv } from '../src/check.js';

const LIMIT_ERROR = /non-empty regular expression of at most 200 characters/;

test('buildLeakRules keeps the built-in patterns and adds custom ones in order', () => {
  const rules = buildLeakRules({ leakPatterns: ['secret-dir'], allowLeaks: ['example'] });
  assert.equal(rules.patterns.length, BUILTIN_PATH_LEAK_PATTERNS.length + 1);
  assert.equal(rules.patterns.at(-1).label, 'secret-dir');
  assert.ok(rules.patterns.at(-1).regex.test('path/SECRET-DIR/x'), 'custom patterns are case-insensitive');
  assert.equal(rules.allows.length, 1);
  assert.ok(rules.allows[0].test('an EXAMPLE line'));
});

test('buildLeakRules accepts a 200-character pattern and rejects 201', () => {
  assert.doesNotThrow(() => buildLeakRules({ leakPatterns: ['a'.repeat(200)] }));
  assert.throws(() => buildLeakRules({ leakPatterns: ['a'.repeat(201)] }), LIMIT_ERROR);
  assert.throws(() => buildLeakRules({ allowLeaks: ['a'.repeat(201)] }), /allow pattern/);
});

test('buildLeakRules rejects empty and non-string patterns', () => {
  assert.throws(() => buildLeakRules({ leakPatterns: [''] }), LIMIT_ERROR);
  assert.throws(() => buildLeakRules({ leakPatterns: [5] }), LIMIT_ERROR);
  assert.throws(() => buildLeakRules({ allowLeaks: [''] }), LIMIT_ERROR);
});

test('buildLeakRules rejects invalid regular expressions with exit code 1', () => {
  assert.throws(() => buildLeakRules({ leakPatterns: ['('] }), (err) => {
    assert.match(err.message, /Invalid leak pattern "\("/);
    assert.equal(err.exitCode, 1);
    return true;
  });
});

test('buildLeakRules allows 32 custom patterns in total and rejects 33', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => `p${i}`);
  assert.doesNotThrow(() => buildLeakRules({ leakPatterns: many(32) }));
  assert.doesNotThrow(() => buildLeakRules({ leakPatterns: many(20), allowLeaks: many(12) }));
  assert.throws(() => buildLeakRules({ leakPatterns: many(33) }), /at most 32/);
  assert.throws(() => buildLeakRules({ leakPatterns: many(20), allowLeaks: many(13) }), /at most 32/);
});

test('leakPatternsFromEnv reads a JSON array of strings', () => {
  assert.deepEqual(leakPatternsFromEnv({}), []);
  assert.deepEqual(leakPatternsFromEnv({ PRGUARD_LEAK_PATTERNS: '  ' }), []);
  assert.deepEqual(leakPatternsFromEnv({ PRGUARD_LEAK_PATTERNS: '["a","b"]' }), ['a', 'b']);
});

test('leakPatternsFromEnv rejects malformed values', () => {
  const message = /PRGUARD_LEAK_PATTERNS must be a JSON array of regular expression strings/;
  assert.throws(() => leakPatternsFromEnv({ PRGUARD_LEAK_PATTERNS: 'not json' }), message);
  assert.throws(() => leakPatternsFromEnv({ PRGUARD_LEAK_PATTERNS: '"a"' }), message);
  assert.throws(() => leakPatternsFromEnv({ PRGUARD_LEAK_PATTERNS: '["a", 5]' }), message);
  assert.throws(() => leakPatternsFromEnv({ PRGUARD_LEAK_PATTERNS: '[5]' }), message);
});
