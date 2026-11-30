// Syntax-only transpilation of the actual .ets adapter for host fault injection.
// Platform type compatibility is checked by the separate ArkTS consumer build.
const fs = require('node:fs');
const ts = require(process.argv[2]);
const pairs = process.argv.slice(3);
if (!pairs.length || pairs.length % 2) {
  console.error('FAIL: expected adapter source/output pairs'); process.exit(2);
}
for (let i = 0; i < pairs.length; i += 2) {
  const source = fs.readFileSync(pairs[i], 'utf8');
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true
  });
  if (result.diagnostics.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)) {
    console.error(`FAIL: platform adapter transpilation: ${pairs[i]}`); process.exit(1);
  }
  fs.writeFileSync(pairs[i + 1], result.outputText);
}
