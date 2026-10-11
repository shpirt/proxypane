#pragma once

// Compile-time core adapter seam. Each core under native/cores/<coreId>/ implements these; the build
// compiles exactly one implementation (see apps/harmony/build.py). The full CoreAdapter C ABI is
// defined in M2-002 and replaces this minimal descriptor.
const char *PpCoreId();
const char *PpCoreFamilyId();
const char *PpCoreAbi();
// True once a symbol of the core library has actually been resolved and called.
bool PpCoreLinked();
