// Syntax-only transpilation of the actual .ets adapter for host fault injection.
// Platform type compatibility is checked by the separate ArkTS consumer build.
const fs = require('node:fs');
const ts = require(process.argv[2]);
const source = fs.readFileSync(process.argv[3], 'utf8');
const result = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  reportDiagnostics: true
});
if (result.diagnostics.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)) {
  console.error('FAIL: platform adapter transpilation'); process.exit(1);
}
fs.writeFileSync(process.argv[4], result.outputText);
