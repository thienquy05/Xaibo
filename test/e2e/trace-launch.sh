#!/bin/sh
# XAIBO-PROD-793 (V1D-T05a; plan v1-D Linux setup record, decision E): the Linux twin of audit-launch.sh. Playwright launches this as the
# Electron executable (its own flags come first), so the program comes from XAIBO_AUDIT_BIN, as there:
#   XAIBO_TRACE=<file> XAIBO_TRACE_NODE=<node> XAIBO_AUDIT_BIN=<program> trace-launch.sh [args]
# strace follows every process and thread the program starts (-f) and records each connect/sendto/sendmsg/sendmmsg and io_uring_setup;
# trace.ts reads it. -v: arrays in full (sendmmsg entries, iovecs; the default abbreviation hides them); -s 0: no payload bytes (sockaddrs still
# print in full). The traced root is this /bin/sh (pid in <file>.root): it runs the canary (trace-canary.ts: one TCP, UDP and DNS attempt, the
# positive controls), then the program as its child (pid in <file>.app; its stdin kept through fd 3, since an & list gets /dev/null) and exits
# with its status (128+n for a signal). So strace always ends by a normal exit and writes its whole trace: when its own tracee dies by a
# signal, strace re-raises it on itself and loses its buffered tail (measured). strace with -o FILE PROG blocks fatal signals: callers signal
# the <file>.app pid; --kill-on-exit ends every tracee if strace itself is killed. The program never sees the XAIBO_TRACE* variables.
# A detached tracee gets ENOSYS on every traced call (--seccomp-bpf), so it fails closed; --network none stays the enforcement.
set -eu
# V1D-T05b (review 5): strace writes "+++ killed by SIGx +++" only for a signal in -e signal=, so the fatal ones are listed (their delivery
# lines, "--- SIGx ---", are skipped by trace.ts). A death by any other signal leaves no exit line: programExit() is then null (unknown).
SIGS=SIGTERM,SIGKILL,SIGINT,SIGHUP,SIGQUIT,SIGSEGV,SIGABRT,SIGBUS,SIGILL,SIGFPE
canary=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/trace-canary.ts
exec /usr/bin/strace -f --seccomp-bpf --kill-on-exit -q -v -s 0 -e trace=connect,sendto,sendmsg,sendmmsg,io_uring_setup -e "signal=$SIGS" -o "$XAIBO_TRACE" -- \
  /bin/sh -c 'echo $$ > "$XAIBO_TRACE.root" && "$XAIBO_TRACE_NODE" "$0" "$XAIBO_TRACE.canary" || exit 96
exec 3<&0
/usr/bin/env -u XAIBO_TRACE -u XAIBO_TRACE_NODE -- "$XAIBO_AUDIT_BIN" "$@" <&3 3<&- &
echo $! > "$XAIBO_TRACE.app"
wait $!' "$canary" "$@"
