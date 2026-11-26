cmake_minimum_required(VERSION 3.5.0)
project(ProxyPaneBridge)

if(DEFINED PACKAGE_FIND_FILE)
    include(${PACKAGE_FIND_FILE})
endif()

# Sources live outside the app module: native/bridge (core-independent) and native/cores/<coreId>.
set(REPO_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../..")
set(BRIDGE "${REPO_ROOT}/native/bridge")

# The selected core is written by apps/harmony/build.py after validating it against config/cores.json;
# there is no default core and no fallback.
set(CORE_INPUTS "${CMAKE_CURRENT_SOURCE_DIR}/../../../../.core-inputs")
if(NOT EXISTS "${CORE_INPUTS}/core.cmake")
    message(FATAL_ERROR "No core selected; run apps/harmony/build.py --core <coreId> --core-artifacts <dir>")
endif()
include("${CORE_INPUTS}/core.cmake")
if(NOT DEFINED PP_CORE_ID OR NOT DEFINED PP_CORE_LIBRARY)
    message(FATAL_ERROR "Invalid core selection file; run apps/harmony/build.py")
endif()
set(CORE_ADAPTER "${REPO_ROOT}/native/cores/${PP_CORE_ID}/core_adapter.cpp")
if(NOT EXISTS "${CORE_ADAPTER}" OR NOT EXISTS "${CORE_INPUTS}/${PP_CORE_LIBRARY}")
    message(FATAL_ERROR "Core ${PP_CORE_ID} has no build adapter or validated library")
endif()

add_library(proxypane SHARED
    ${BRIDGE}/napi_init.cpp
    ${BRIDGE}/control/control_server.cpp
    ${BRIDGE}/control/control_server_engine.cpp
    ${BRIDGE}/session/log_ring.cpp
    ${BRIDGE}/session/protection_queue.cpp
    ${BRIDGE}/session/session_owner.cpp
    ${BRIDGE}/session/session_napi.cpp
    ${CORE_ADAPTER})
set_target_properties(proxypane PROPERTIES SKIP_BUILD_RPATH TRUE)
target_compile_features(proxypane PRIVATE cxx_std_17)
target_compile_options(proxypane PRIVATE -Wall -Wextra)
target_include_directories(proxypane PRIVATE ${BRIDGE} ${BRIDGE}/control ${CORE_INPUTS})

add_library(ppcore SHARED IMPORTED)
# The library's SONAME was checked against the registry before configuration.
set_target_properties(ppcore PROPERTIES IMPORTED_LOCATION "${CORE_INPUTS}/${PP_CORE_LIBRARY}")
target_link_libraries(proxypane PUBLIC libace_napi.z.so libhilog_ndk.z.so)
target_link_libraries(proxypane PRIVATE ppcore)
