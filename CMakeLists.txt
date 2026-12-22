cmake_minimum_required(VERSION 3.20)
project(luxdesktop CXX C)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

# ── Lux, vendored as plain source (vendor/lux, copied in as-is, not a git
# submodule: no network dependency to build this project once cloned) ───────
# Built exactly as Lux itself builds it -- nothing here patches its
# CMakeLists.txt or its source. LUX_EXAMPLES/LUX_FUZZ are switched off only
# because this project has no use for Lux's own examples or fuzz harnesses,
# not because anything about them is incompatible.
set(LUX_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LUX_FUZZ     OFF CACHE BOOL "" FORCE)
# Modulos de Lux que Localify no usa (sqlite, http y los base_modules si):
# apagados para no enlazar OpenSSL/zlib/libjpeg/cairo/libpq/mysql en un
# binario que no los llama.
foreach(_m PDF POSTGRES MYSQL CRYPTO GZIP IMAGE)
    set(LUX_${_m} OFF CACHE BOOL "" FORCE)
endforeach()
# Módulos nativos de Lux que ninguna parte de app/ importa (correo, claves, OTP, zip, csv).
# En Android además rooms y test (ni app/ ni server/ los importan; mail.cpp ya
# queda fuera por vendor/lux). OJO: nada de ellos se puede `import`ar en Android.
set(LUX_MODULE_EXCLUDE "" CACHE STRING "" FORCE)
set(_excluded_modules imap mailparse keyring otp zip csv)
if(ANDROID)
    list(APPEND _excluded_modules rooms test)
endif()
foreach(_m ${_excluded_modules})
    list(APPEND LUX_MODULE_EXCLUDE "src/lux_script/modules/base_modules/${_m}.cpp")
endforeach()

# Android size/battery flags (they must precede add_subdirectory: they apply to
# lux, lux_script and the modules too). -g0: no debug info (AGP strips the .so
# anyway; this shrinks the 73 MB of intermediates). Hidden visibility + the
# version script below leave only the JNI entry points exported.
if(ANDROID)
    set(CMAKE_C_FLAGS   "${CMAKE_C_FLAGS} -g0 -fvisibility=hidden")
    set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} -g0 -fvisibility=hidden -fvisibility-inlines-hidden")
    # Off by default: measured -61 KB (0.7%) only, not worth the risk with --whole-archive registrars.
    option(LUX_ANDROID_LTO "ThinLTO for the Android build" OFF)
    # Manual -flto=thin: CMAKE_INTERPROCEDURAL_OPTIMIZATION makes CMake 3.22 link
    # with gold, which does not know --pack-dyn-relocs.
    if(LUX_ANDROID_LTO)
        set(CMAKE_C_FLAGS   "${CMAKE_C_FLAGS} -flto=thin")
        set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} -flto=thin")
    endif()
endif()
# Windows no trae libsqlite3: se compila la amalgamation incluida y se le pasa a Lux rellenando de
# antemano las variables de su find_path/find_library (como en Homeflix-Local).
if(WIN32)
    add_library(sqlite3_vendored STATIC third_party/sqlite/sqlite3.c)
    target_compile_definitions(sqlite3_vendored PRIVATE SQLITE_ENABLE_FTS5 SQLITE_THREADSAFE=1 SQLITE_OMIT_LOAD_EXTENSION)
    set(SQLITE3_INC ${CMAKE_CURRENT_SOURCE_DIR}/third_party/sqlite CACHE PATH "" FORCE)
    set(SQLITE3_LIB sqlite3_vendored CACHE STRING "" FORCE)
endif()
add_subdirectory(vendor/lux)

# ── Android: no window, no GTK -- the Kotlin Activity (android/) owns a
# WebView and loads libluxapp.so, which only runs the Lux server. Gradle
# drives this very file through externalNativeBuild; see android/README.md.
if(ANDROID)
    set(LUX_APP_DIR ${CMAKE_CURRENT_SOURCE_DIR}/app CACHE PATH "Lux app directory to embed")

    # respack runs at BUILD time on the HOST, so it can't be an ordinary
    # target here (that would be cross-compiled for the phone).
    find_program(LUX_HOST_CXX NAMES c++ g++ clang++ REQUIRED NO_CMAKE_FIND_ROOT_PATH)
    set(_respack ${CMAKE_CURRENT_BINARY_DIR}/respack_host)
    add_custom_command(
        OUTPUT  ${_respack}
        COMMAND ${LUX_HOST_CXX} -std=c++20 -O1 -I${CMAKE_CURRENT_SOURCE_DIR}/include
                ${CMAKE_CURRENT_SOURCE_DIR}/tools/respack/respack.cpp -o ${_respack}
        DEPENDS tools/respack/respack.cpp
        VERBATIM)

    file(GLOB_RECURSE _app_files CONFIGURE_DEPENDS ${LUX_APP_DIR}/*)
    list(FILTER _app_files EXCLUDE REGEX "${LUX_APP_DIR}/(data|\\.lux-native)/.*")
    set(_generated ${CMAKE_CURRENT_BINARY_DIR}/generated/luxapp_resources.cpp)
    add_custom_command(
        OUTPUT  ${_generated}
        COMMAND ${_respack} ${LUX_APP_DIR} ${_generated}
        DEPENDS ${_respack} ${_app_files}
        VERBATIM)

    # Size: -Os for the interpreter + modules, -O2 for the HTTP core.
    target_compile_options(lux_script PRIVATE -Os)
    target_compile_options(lux PRIVATE -O2)

    # The app's --native code, ahead of time: a HOST `lux` (the desktop build's, -DLUX_HOST_LUX=<path>) writes the
    # generated C++ (LUX_NATIVE_EMIT, native_build.cpp) and it is compiled into the library, where boot.cpp finds
    # it through `lux_native_manifest`. No compiler on the phone; routes and ticks run as machine code instead of
    # on the bytecode VM. Without LUX_HOST_LUX the app runs on bytecode, as before.
    set(LUX_HOST_LUX "" CACHE FILEPATH "Host lux binary (desktop build of vendor/lux) to generate the app's native code")
    set(_native_src "")
    if(LUX_HOST_LUX)
        set(_native_src ${CMAKE_CURRENT_BINARY_DIR}/generated/luxapp_native.cpp)
        add_custom_command(
            OUTPUT  ${_native_src}
            COMMAND ${CMAKE_COMMAND} -E rm -f ${_native_src}
            COMMAND ${CMAKE_COMMAND} -E touch ${_native_src}   # nothing representable: an empty file, bytecode at run time
            COMMAND ${CMAKE_COMMAND} -E env LUX_NATIVE_EMIT=${_native_src} ${LUX_HOST_LUX} --native --check .
            WORKING_DIRECTORY ${LUX_APP_DIR}
            DEPENDS ${_app_files} ${LUX_HOST_LUX}
            COMMENT "luxapp: generating the app's native code"
            VERBATIM)
        # -O2, not the -Os of the rest: this is the app's hot code
        set_source_files_properties(${_native_src} PROPERTIES COMPILE_OPTIONS "-std=gnu++23;-O2;-fno-semantic-interposition;-fvisibility=default")   # dlsym needs its symbols
    endif()

    add_library(luxapp SHARED src/boot.cpp src/android.cpp ${_generated} ${_native_src})
    target_compile_options(luxapp PRIVATE -Os)
    # Only Java_* and JNI_OnLoad are exported (android/jni.map); the rest is local.
    # --pack-dyn-relocs=android (APS2) is safe on minSdk 28; relr needs API 30.
    target_link_options(luxapp PRIVATE
        -Wl,--exclude-libs,ALL
        -Wl,--version-script=${CMAKE_CURRENT_SOURCE_DIR}/android/jni.map
        -fuse-ld=lld
        -Wl,--icf=all
        -Wl,--pack-dyn-relocs=android
        -Wl,--build-id=none)
    set_target_properties(luxapp PROPERTIES LINK_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/android/jni.map)
    target_include_directories(luxapp PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/include)
    set(THREADS_PREFER_PTHREAD_FLAG ON)
    find_package(Threads REQUIRED)
    target_link_libraries(luxapp PRIVATE
        -Wl,--whole-archive lux_script -Wl,--no-whole-archive
        lux Threads::Threads log)
    return()
endif()

# Lux's own CMakeLists.txt already finds this, but the resulting imported
# target isn't guaranteed visible back up in this scope -- cheap and
# idempotent to ask for it again here.
set(THREADS_PREFER_PTHREAD_FLAG ON)
find_package(Threads REQUIRED)

# ── The native window shell (GTK3 + WebKitGTK via the vendored webview.h) ───
# Same skip-if-missing spirit as Lux's own pdf/http modules: required here
# (this project IS the desktop shell), so missing dev packages are a hard
# configure error with the exact fix, not a silent partial build.
if(WIN32)
    # Windows: webview.h's WebView2 (Edge) backend instead of GTK/WebKit. It
    # #includes "WebView2.h", which is NOT vendored: take it from the
    # Microsoft.Web.WebView2 NuGet package (build/native/include/WebView2.h)
    # and point at it with -DWEBVIEW2_INCLUDE_DIR=<dir> (or drop it in
    # third_party/webview2/). No WebView2Loader.dll/.lib is needed: webview.h
    # ships its own loader. The WebView2 Runtime must exist at run time
    # (preinstalled on Windows 11).
    # Toolchain: MinGW-w64 (GNU ld; the whole-archive trick below is GNU-only).
    if(NOT MINGW)
        message(FATAL_ERROR "Windows build is only set up for MinGW-w64 (g++/clang++ with GNU ld).")
    endif()
    find_path(WEBVIEW2_INCLUDE_DIR WebView2.h
        HINTS ${CMAKE_CURRENT_SOURCE_DIR}/third_party/webview2 ENV WEBVIEW2_INCLUDE_DIR)
    if(NOT WEBVIEW2_INCLUDE_DIR)
        message(FATAL_ERROR
            "WebView2.h not found. Get the Microsoft.Web.WebView2 NuGet package, then pass "
            "-DWEBVIEW2_INCLUDE_DIR=<pkg>/build/native/include (or copy WebView2.h to third_party/webview2/).")
    endif()
    set(LOCALIFY_WINDOW_SRC src/desktop_window_win.cpp)
    # Win10 1607+ APIs (GetDpiForWindow) are used by the window shell.
    add_compile_definitions(_WIN32_WINNT=0x0A00 WINVER=0x0A00)
else()
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(LUX_GTK REQUIRED gtk+-3.0)
    pkg_check_modules(LUX_WEBKIT QUIET webkit2gtk-4.1)
    if(NOT LUX_WEBKIT_FOUND)
        pkg_check_modules(LUX_WEBKIT REQUIRED webkit2gtk-4.0)
    endif()
    set(LOCALIFY_WINDOW_SRC src/desktop_window.cpp)
endif()

# ── respack: embeds an app's source directory into a generated .cpp ─────────
# respack corre en la máquina de compilación: en una cruzada a Windows (MinGW) se pasa el del host
# con -DLUX_HOST_RESPACK=<ruta> (compilar antes la versión Linux).
if(WIN32 AND CMAKE_CROSSCOMPILING)
    if(NOT LUX_HOST_RESPACK)
        message(FATAL_ERROR "Cruzada a Windows: pasa -DLUX_HOST_RESPACK=<ruta al respack del host>")
    endif()
    add_executable(respack IMPORTED)
    set_target_properties(respack PROPERTIES IMPORTED_LOCATION ${LUX_HOST_RESPACK})
else()
    add_executable(respack tools/respack/respack.cpp)
    target_include_directories(respack PRIVATE include)
endif()

# Shared by every target that embeds the Lux runtime + native window
# (the packaged `app` binary below and the live `app-dev` one).
function(_lux_desktop_link name)
    target_include_directories(${name} PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/include
        ${CMAKE_CURRENT_SOURCE_DIR}/third_party)
    if(WIN32)
        target_include_directories(${name} PRIVATE ${WEBVIEW2_INCLUDE_DIR})
        target_link_libraries(${name} PRIVATE
            ole32 oleaut32 shell32 shlwapi user32 advapi32 version comdlg32 ws2_32)
        target_link_options(${name} PRIVATE -static-libgcc -static-libstdc++ -Wl,--allow-multiple-definition)
    else()
        target_include_directories(${name} PRIVATE ${LUX_GTK_INCLUDE_DIRS} ${LUX_WEBKIT_INCLUDE_DIRS})
        target_link_directories(${name} PRIVATE ${LUX_GTK_LIBRARY_DIRS} ${LUX_WEBKIT_LIBRARY_DIRS})
    endif()
    # --whole-archive: liblux_script.a is linked member-by-member, and a
    # module .cpp with nothing else in this binary referencing it (true of
    # sqlite/hash/regex/... whenever the app doesn't happen to call
    # window_config() into pulling it in some other way) would otherwise be
    # silently dropped -- along with the LUX_REGISTER_MODULE side effect
    # that makes `import <it>` work at all. Same trick Lux's own
    # lux_link_script() uses for lux-bin (vendor/lux/CMakeLists.txt), just
    # not reachable from here since that function's scope does not extend
    # back up past add_subdirectory().
    target_link_libraries(${name} PRIVATE
        -Wl,--whole-archive lux_script -Wl,--no-whole-archive
        lux Threads::Threads)
    if(NOT WIN32)
        target_link_libraries(${name} PRIVATE ${LUX_GTK_LIBRARIES} ${LUX_WEBKIT_LIBRARIES})
    endif()
endfunction()

# Declares one app: DIR's own directory (LuxScript + templates + static
# assets -- window title/size included, see app/app.lux's `window:` block)
# gets embedded into a single native executable called NAME. Nothing about
# the app is read at configure time beyond its file list -- respack runs at
# BUILD time, so editing app.lux and rebuilding is enough, no need to
# reconfigure, and nothing here needs editing when the app's own config
# changes.
function(add_lux_desktop_app name)
    cmake_parse_arguments(APP "" "DIR;ID" "" ${ARGN})
    if(NOT APP_DIR)
        message(FATAL_ERROR "add_lux_desktop_app(${name}): DIR is required")
    endif()
    if(NOT APP_ID)
        set(APP_ID ${name})
    endif()

    file(GLOB_RECURSE _app_files CONFIGURE_DEPENDS ${APP_DIR}/*)
    # ./data/ is the app's own RUNTIME state (SQLite database, WAL files):
    # never embedded into the binary -- extracting a stale build-time copy
    # over it at boot would destroy the user's library.
    list(FILTER _app_files EXCLUDE REGEX "${APP_DIR}/(data|\\.lux-native)/.*")
    # The file LIST as a dependency too: deleting a file from DIR leaves every
    # remaining dependency older than the generated .cpp, so without this the
    # deleted file stayed embedded (and running) in the binary. file(CONFIGURE)
    # only rewrites the stamp when the list actually changes.
    set(_listado ${CMAKE_CURRENT_BINARY_DIR}/generated/${name}_files.txt)
    string(REPLACE ";" "\n" _listado_txt "${_app_files}")
    file(CONFIGURE OUTPUT ${_listado} CONTENT "${_listado_txt}\n")
    set(_generated ${CMAKE_CURRENT_BINARY_DIR}/generated/${name}_resources.cpp)
    add_custom_command(
        OUTPUT  ${_generated}
        COMMAND respack ${APP_DIR} ${_generated}
        DEPENDS respack ${_app_files} ${_listado}
        COMMENT "luxdesktop: embedding resources for ${name}"
        VERBATIM
    )

    # The UI server is Lux's own main(), renamed lux_main() by LUX_EMBEDDED and run on a thread by runtime.cpp
    set(_lux_main ${CMAKE_CURRENT_SOURCE_DIR}/vendor/lux/src/lux_script/main.cpp)
    set_source_files_properties(${_lux_main} PROPERTIES COMPILE_DEFINITIONS LUX_EMBEDDED)
    add_executable(${name} src/runtime.cpp src/audio_engine.cpp src/desktop_common.cpp ${LOCALIFY_WINDOW_SRC} src/mpris.cpp src/discord_rpc.cpp ${_lux_main} ${_generated})
    target_compile_definitions(${name} PRIVATE LUXDESKTOP_APP_ID="${APP_ID}")
    _lux_desktop_link(${name})
    if(WIN32)
        # GUI subsystem: no console window. MinGW's CRT start-up still calls main().
        target_link_options(${name} PRIVATE -mwindows)
    endif()
endfunction()

# ── The app ───────────────────────────────────────────────────────────────
# app/ is where the work happens: app.lux, templates/, static assets, window
# title/size (via the window: block) -- everything. This line is the only
# thing in this file that ever names it.
add_lux_desktop_app(localify DIR ${CMAKE_CURRENT_SOURCE_DIR}/app ID localify)

# ── Dev mode (src/dev.cpp) ───────────────────────────────────────────────
# Reads app/ straight off disk and hot-reloads it through LuxScript's own
# compiler -- no respack, no rebuilding THIS binary after editing app.lux, a
# template or a static file. Run ./build/localify-dev while you work.
add_executable(localify-dev src/dev.cpp src/audio_engine.cpp src/desktop_common.cpp ${LOCALIFY_WINDOW_SRC} src/mpris.cpp src/discord_rpc.cpp)
target_compile_definitions(localify-dev PRIVATE
    LUXDESKTOP_APP_DIR="${CMAKE_CURRENT_SOURCE_DIR}/app")
_lux_desktop_link(localify-dev)

# ── Motor de audio: tests sin dispositivo (render() a mano) ───────────────
add_executable(audio_engine_test tests/audio_engine_test.cpp src/audio_engine.cpp)
target_include_directories(audio_engine_test PRIVATE include third_party)
target_link_libraries(audio_engine_test PRIVATE Threads::Threads ${CMAKE_DL_LIBS})
enable_testing()
add_test(NAME audio_engine COMMAND audio_engine_test)

# ── Sin ventana: servidor + motor de audio, para tests de extremo a extremo ──
add_executable(app-headless src/headless.cpp src/audio_engine.cpp src/desktop_common.cpp ${LOCALIFY_WINDOW_SRC} src/mpris.cpp src/discord_rpc.cpp)
_lux_desktop_link(app-headless)
add_test(NAME e2e_audio COMMAND python3 ${CMAKE_CURRENT_SOURCE_DIR}/tests/e2e_audio.py $<TARGET_FILE:app-headless>)
add_test(NAME regresiones COMMAND python3 ${CMAKE_CURRENT_SOURCE_DIR}/tests/regresiones.py $<TARGET_FILE:app-headless>)
foreach(_t editor-modelo i18n dnd)
    add_test(NAME ${_t} COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/${_t}.mjs)
endforeach()
add_test(NAME ui COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/ui.mjs $<TARGET_FILE:app-headless>)
set_tests_properties(ui PROPERTIES SKIP_RETURN_CODE 2)   # sin chromium
