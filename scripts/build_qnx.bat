@echo off
rem Cross-compile AION native code for QNX 8.0 x86_64 with q++.
rem Usage: scripts\build_qnx.bat            (QNX SDP path from QNX_SDP or D:\QNXHACKS)
setlocal
if "%QNX_SDP%"=="" set QNX_SDP=D:\QNXHACKS
if not exist "%QNX_SDP%\qnxsdp-env.bat" (
  echo build_qnx: %QNX_SDP%\qnxsdp-env.bat not found. Set QNX_SDP to your SDP 8.0 install.
  exit /b 1
)
call "%QNX_SDP%\qnxsdp-env.bat" >nul
@echo off
cd /d "%~dp0.."
if not exist build mkdir build

rem Build id: git revision of runtime/ and generated/ (all fleet machines), marked -dirty if they have local changes.
set GITREV=nogit
for /f %%i in ('git rev-parse --short^=10 HEAD 2^>nul') do set GITREV=%%i
set DIRTY=
for /f %%i in ('git status --porcelain -- runtime generated 2^>nul') do set DIRTY=-dirty
echo #define AION_BUILD_ID "qnx800-x86_64-%GITREV%%DIRTY%"> build\build_id.h
echo build_qnx: build id qnx800-x86_64-%GITREV%%DIRTY%

set CXX=q++ -Vgcc_ntox86_64 -std=c++17 -D_QNX_SOURCE -Wall -Wextra -O2
set FAILED=0

call :build hello            runtime\smoke\hello.cpp
call :build ipc_smoke        runtime\smoke\ipc_smoke.cpp
call :build policy_tests     generated\generated_tests.cpp -Igenerated
if exist runtime\supervisor.cpp call :build aion_supervisor runtime\supervisor.cpp -Igenerated -Iruntime\include
if exist runtime\bridge.cpp     call :build aion_bridge     runtime\bridge.cpp -Igenerated -Iruntime\include -Ibuild -lsocket
if exist runtime\bench\policy_bench.cpp call :build policy_bench runtime\bench\policy_bench.cpp -Igenerated -Iruntime\include

rem Every other machine of specifications/fleet.yaml: its own policy, supervisor and bridge.
rem (The first machine, warehouse_bot, is the reference build above.)
for /f "skip=1 tokens=1,3,4" %%a in ('node scripts\fleet.ts list') do call :machine %%a %%b %%c

q++ -V 2>&1 | findstr /C:"(default)" > build\toolchain.txt
echo build_qnx: toolchain %QNX_HOST%
if %FAILED%==0 (echo build_qnx: all targets built) else (echo build_qnx: %FAILED% target^(s^) failed)
exit /b %FAILED%

:machine
set MID=%1
set GEN=%2
set OUT=%3
set GEN=%GEN:/=\%
set OUT=%OUT:/=\%
if not exist %OUT% mkdir %OUT%
call :build %OUT:build\=%\policy_tests    %GEN%\generated_tests.cpp -I%GEN%
call :build %OUT:build\=%\aion_supervisor runtime\supervisor.cpp -I%GEN% -Iruntime\include
call :build %OUT:build\=%\aion_bridge     runtime\bridge.cpp -I%GEN% -Iruntime\include -Ibuild -lsocket
exit /b 0

:build
set NAME=%1
set SRC=%2
shift & shift
%CXX% %1 %2 %3 %4 %SRC% -o build\%NAME%
if errorlevel 1 (
  echo build_qnx: FAILED %NAME%
  set /a FAILED+=1
) else (
  echo build_qnx: built build\%NAME%
)
exit /b 0
