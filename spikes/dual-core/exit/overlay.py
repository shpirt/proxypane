"""Build B over a fresh copy of A without modifying either production app."""
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from stage import HOST, stage


def overlay():
    stage()
    src = HOST / 'entry/src/main'
    for sub in ('ets/pages/Index.ets', 'ets/vpn/Channel.ets', 'ets/vpn/ProbeVpnAbility.ets', 'cpp/gate.cpp'):
        shutil.copyfile(HERE / Path(sub).name, src / sub)
    cpp = src / 'cpp'
    with (cpp / 'CMakeLists.txt').open('a') as out:
        out.write('\ntarget_sources(nativeprobe PRIVATE gate.cpp)\n')
    with (cpp / 'types/libnativeprobe/Index.d.ts').open('a') as out:
        out.write('export const gate: (path: string, pid: number, action: number) => number;\n')
    init = cpp / 'napi_init.cpp'
    code = init.read_text().replace('namespace {', 'napi_value ExitGate(napi_env, napi_callback_info);\nnamespace {', 1)
    code = code.replace('    napi_property_descriptor desc', '''    napi_property_descriptor gate = {"gate", nullptr, ExitGate, nullptr, nullptr, nullptr, napi_default, nullptr};
    if (napi_define_properties(env, exports, 1, &gate) != napi_ok) return nullptr;
    napi_property_descriptor desc''', 1)
    if code.count('ExitGate') != 2:
        raise ValueError('Review changed A bridge')
    init.write_text(code)


if __name__ == '__main__':
    overlay()
