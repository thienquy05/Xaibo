#!/bin/sh
# XAIBO-PROD-636 (V1M-T05, D-M-06 decision 4): build the mission launcher from src/native/mission-exec.c for packaging. The owner
# installs it root-owned at /Library/Application Support/Xaibo/mission-exec (Xaibo shows the command; it never installs it).
# Production build only: never -DXAIBO_TEST. Output: .cache/mission-exec/mission-exec, signed ad hoc.
set -eu
mkdir -p .cache/mission-exec
/usr/bin/cc -std=c11 -O2 -Wall -Wextra -Werror -fstack-protector-strong -D_FORTIFY_SOURCE=2 -o .cache/mission-exec/mission-exec src/native/mission-exec.c
codesign --force --sign - .cache/mission-exec/mission-exec
# XAIBO-PROD-654 (V1M-T15i): the containment evidence probe main runs under the installed profile (resources/bin/mission-probe)
/usr/bin/cc -std=c11 -O2 -Wall -Wextra -Werror -fstack-protector-strong -D_FORTIFY_SOURCE=2 -o .cache/mission-exec/mission-probe src/native/mission-probe.c
codesign --force --sign - .cache/mission-exec/mission-probe
