// XAIBO-PROD-636 (V1M-T05) test helper: synthetic process trees for the mission-exec sweep tests. Started with an absolute
// argv[0] under the test root, so the test build of the launcher selects it by executable path. Synthetic, no network.
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <netinet/in.h>
#include <servers/bootstrap.h>
#include <sys/socket.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc.h>
#include <sys/stat.h>
#include <unistd.h>

extern char **environ;

static void nap(const char *s) { int n = atoi(s); for (int i = 0; i < n * 10; i++) usleep(100000); }

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  const char *mode = argv[1];
  const char *secs = argc > 2 ? argv[2] : "30";
  if (!strcmp(mode, "sleep")) { nap(secs); return 0; }
  if (!strcmp(mode, "ignore-term")) { signal(SIGTERM, SIG_IGN); printf("ready\n"); fflush(stdout); nap(secs); return 0; }
  if (!strcmp(mode, "detach")) { // a grandchild in a new session with a cleared environment, reparented to launchd
    pid_t c = fork();
    if (c == 0) {
      setsid();
      if (fork() == 0) { char *e[] = { NULL }; char *a[] = { argv[0], "ignore-term", (char *)secs, NULL }; execve(argv[0], a, e); _exit(127); }
      _exit(0);
    }
    nap(secs);
    return 0;
  }
  if (!strcmp(mode, "forker")) { // keeps forking: the sweep must freeze it before it can outrun TERM
    for (int i = 0; i < 400; i++) { if (fork() == 0) { nap(secs); _exit(0); } usleep(5000); }
    nap(secs);
    return 0;
  }
  if (!strcmp(mode, "stopper")) { // review H1: keeps freezing every other process under argv[2], the way hostile mission code could
    static pid_t pids[16384];
    size_t len = strlen(secs);
    for (int round = 0; round < 200000; round++) {
      int n = proc_listpids(PROC_ALL_PIDS, 0, pids, sizeof pids) / (int)sizeof(pid_t);
      for (int i = 0; i < n; i++) {
        char path[PROC_PIDPATHINFO_MAXSIZE];
        if (pids[i] <= 0 || pids[i] == getpid() || proc_pidpath(pids[i], path, sizeof path) <= 0) continue;
        if (!strncmp(path, secs, len) && path[len] == '/') kill(pids[i], SIGSTOP);
      }
      usleep(500);
    }
    return 0;
  }
  if (!strcmp(mode, "list")) { // processes running an executable under argv[2] (ps is unavailable inside the command sandbox)
    static pid_t pids[16384];
    int n = proc_listpids(PROC_ALL_PIDS, 0, pids, sizeof pids) / (int)sizeof(pid_t);
    size_t len = strlen(secs);
    for (int i = 0; i < n; i++) {
      char path[PROC_PIDPATHINFO_MAXSIZE];
      if (pids[i] <= 0 || pids[i] == getpid() || proc_pidpath(pids[i], path, sizeof path) <= 0) continue;
      struct proc_bsdinfo bi;
      int stopped = proc_pidinfo(pids[i], PROC_PIDTBSDINFO, 0, &bi, sizeof bi) == (int)sizeof bi && bi.pbi_status == SSTOP;
      if (!strncmp(path, secs, len) && path[len] == '/') printf("%d %s %s\n", (int)pids[i], stopped ? "T" : "R", path);
    }
    return 0;
  }
  if (!strcmp(mode, "-f")) { // V1M-T09: a fake sandbox-exec that shows the argv and environment the launcher built
    for (int i = 0; i < argc; i++) printf("arg=%s\n", argv[i]);
    char cwd[1024]; printf("cwd=%s\n", getcwd(cwd, sizeof cwd) ? cwd : "?");
    for (char **e = environ; *e; e++) printf("env=%s\n", *e);
    fflush(stdout); fprintf(stderr, "stderr=merged\n"); // V1M-T15f: the launcher merges the check's stderr into stdout
    if (!strcmp(argv[argc - 1], "linger")) nap("30"); // argv[2] is the profile here, not a duration // XAIBO-PROD-667: a check that keeps running (the M20 harness)
    return 0;
  }
  // V1M-T09 containment probes: exit 0 when the operation was allowed, 1 when it was refused
  if (!strcmp(mode, "connect")) { int s = socket(AF_INET, SOCK_STREAM, 0); if (s < 0) return 1; struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(9) };
    inet_pton(AF_INET, "127.0.0.1", &a.sin_addr); int r = connect(s, (struct sockaddr *)&a, sizeof a); return (r == 0 || errno == ECONNREFUSED) ? 0 : 1; }
  if (!strcmp(mode, "write")) { int fd = open(secs, O_WRONLY | O_CREAT | O_TRUNC, 0600); return fd >= 0 ? 0 : 1; }
  if (!strcmp(mode, "read")) { int fd = open(secs, O_RDONLY); return fd >= 0 ? 0 : 1; }
  if (!strcmp(mode, "mach")) { mach_port_t p; return bootstrap_look_up(bootstrap_port, secs, &p) == KERN_SUCCESS ? 0 : 1; }
  if (!strcmp(mode, "exec")) { char *a[] = { (char *)secs, "sleep", "0", NULL }; execv(secs, a); return 1; }
  if (!strcmp(mode, "dlopen")) { return dlopen(secs, RTLD_NOW) ? 0 : 1; }
  if (!strcmp(mode, "kill")) { return kill(atoi(secs), SIGCONT) == 0 ? 0 : 1; }
  if (!strcmp(mode, "argv-stdin")) { // V1M-T07: a fake claude that shows the launcher-built argv and the prompt it got on stdin
    for (int i = 0; i < argc; i++) printf("arg=%s\n", argv[i]);
    char buf[4096]; size_t n = fread(buf, 1, sizeof buf - 1, stdin); buf[n] = 0;
    printf("stdin=%s\n", buf);
    return 0;
  }
  if (!strcmp(mode, "env")) {
    mode_t m = umask(0); char cwd[1024];
    printf("umask=%04o\n", m);
    printf("cwd=%s\n", getcwd(cwd, sizeof cwd) ? cwd : "?");
    for (int i = 0; i < argc; i++) printf("arg=%s\n", argv[i]);
    for (char **e = environ; *e; e++) printf("env=%s\n", *e);
    return 0;
  }
  return 2;
}
