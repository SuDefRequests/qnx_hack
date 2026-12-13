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

set CXX=q++ -Vgcc_ntox86_64 -std=c++17 -D_QNX_SOURCE -Wall -Wextra -O2
set FAILED=0

call :build hello            runtime\smoke\hello.cpp
call :build ipc_smoke        runtime\smoke\ipc_smoke.cpp
call :build policy_tests     generated\generated_tests.cpp -Igenerated
if exist runtime\supervisor.cpp call :build aion_supervisor runtime\supervisor.cpp -Igenerated -Iruntime\include
if exist runtime\bridge.cpp     call :build aion_bridge     runtime\bridge.cpp -Igenerated -Iruntime\include -lsocket

q++ -V 2>&1 | findstr /C:"(default)" > build\toolchain.txt
echo build_qnx: toolchain %QNX_HOST%
if %FAILED%==0 (echo build_qnx: all targets built) else (echo build_qnx: %FAILED% target^(s^) failed)
exit /b %FAILED%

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
