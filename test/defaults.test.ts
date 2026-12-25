import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

interface ContributionPackage {
  name: string;
  version: string;
  publisher: string;
  activationEvents: string[];
  contributes: {
    commands: Array<{ command: string; category: string }>;
    configuration: { title: string; properties: Record<string, { default?: unknown }> };
  };
}

const root = path.resolve(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as ContributionPackage;
const props = pkg.contributes.configuration.properties;

test('ships StructFill 0.3.0 with the new user-facing defaults and names', () => {
  assert.equal(pkg.name, 'structfill');
  assert.equal(pkg.version, '0.3.0');
  assert.equal(pkg.publisher, 'local');
  assert.equal(pkg.contributes.configuration.title, 'StructFill');
  assert.ok(pkg.contributes.commands.some((command) => command.command === 'structFill.triggerSuggest' && command.category === 'StructFill'));
  assert.ok(pkg.activationEvents.includes('onCommand:structFill.triggerSuggest'));
  assert.equal(props['structFill.layout']?.default, 'multiline');
  assert.equal(props['structFill.floatingDefault']?.default, 'NAN');
  assert.equal(props['structFill.integerDefault']?.default, '0');
  assert.equal(props['structFill.pointerDefault']?.default, 'NULL');
  assert.equal(props['structFill.snippetPlaceholders']?.default, true);
  assert.equal(Object.keys(props).every((key) => key.startsWith('structFill.')), true);
});
