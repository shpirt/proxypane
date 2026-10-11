// sing-box implementation of the compile-time core seam. The library and header come from the
// pinned build in config/cores.json (pp-box-1 ABI), validated by apps/harmony/build.py.
#include "core_adapter.h"

#include <cstdint>

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function"
#pragma clang diagnostic ignored "-Wunused-variable"
#include "libppsingbox.h"
#pragma clang diagnostic pop

const char *PpCoreId() { return "sing-box"; }
const char *PpCoreFamilyId() { return "sing-box"; }
const char *PpCoreAbi() { return "pp-box-1"; }

bool PpCoreLinked()
{
    // A real call into the core library: the bridge then depends on it (DT_NEEDED) and the
    // package check can verify that only the selected core is linked.
    return PpBoxMetric(0) >= 0;
}
