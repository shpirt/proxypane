const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { ESLint } = require('eslint');
const ts = require('typescript-eslint');

process.chdir(path.resolve(__dirname, '../..'));
const engine = new ESLint({
  overrideConfigFile: true,
  allowInlineConfig: false,
  overrideConfig: [{
    files: ['**/*.ts'],
    plugins: { '@typescript-eslint': ts.plugin },
    languageOptions: {
      parser: ts.parser,
      parserOptions: {
        // lintText supplies an in-memory control. CI single-run programs read the disk file instead.
        disallowAutomaticSingleRunInference: true,
        tsconfigRootDir: process.cwd(),
        project: ['tests/session/tsconfig.json', 'tests/profile/tsconfig.json']
      }
    },
    rules: {
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-for-in-array': 'error',
      '@typescript-eslint/no-duplicate-enum-values': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-base-to-string': 'error'
    }
  }]
});

async function main() {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard',
    '--', 'apps/harmony/*.ts', 'modules/*.ts'], { encoding: 'utf8' }).split('\0')
    .filter(f => f && !f.endsWith('.d.ts') && path.basename(f) !== 'hvigorfile.ts'
      && fs.lstatSync(f, { throwIfNoEntry: false })?.isFile());
  assert(files.length > 0, 'No product TypeScript inputs');
  // Exercise error severities against the real parser project, without changing any source.
  const [probe] = await engine.lintText(
    'async function f(o: object) { await 1; Promise.resolve(); String(o); } function g(x: any): number { return x; }',
    { filePath: files[0] }
  );
  for (const ruleId of [
    '@typescript-eslint/await-thenable',
    '@typescript-eslint/no-floating-promises',
    '@typescript-eslint/no-unsafe-return',
    '@typescript-eslint/no-base-to-string'
  ]) {
    assert(probe.messages.some(m => m.ruleId === ruleId && m.severity === 2), `expected error from ${ruleId}`);
  }

  const results = await engine.lintFiles(files);
  assert.deepEqual(results.map(r => r.filePath).sort(), files.map(f => path.resolve(f)).sort());
  console.log('TypeScript files:', results.length);
  console.log((await engine.loadFormatter('stylish')).format(results));
  if (results.some(r => r.errorCount || r.messages.some(m => !m.ruleId))) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
