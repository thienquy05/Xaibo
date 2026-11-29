// XAIBO-PROD-654 (V1M-T15i; design .handoff/v1m-t15i-design.md v2): the containment evidence probe. One operation per run, named by
// argv[1], so the evidence run can show each sandbox control denied under the installed profile and allowed with its one inverse
// allowance. Prints strerror(errno) on a failure, so a denial is told apart from any other error ("Operation not permitted" is the
// sandbox's EPERM). No network beyond the loopback connect attempt; writes only the path it is given.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <servers/bootstrap.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static int fail(void) { fprintf(stdout, "mission-probe: %s\n", strerror(errno)); fflush(stdout); return 1; }

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  const char *mode = argv[1], *arg = argc > 2 ? argv[2] : "";
  if (!strcmp(mode, "connect")) { // the loopback discard service; a refused connection still reached the network stack, so it counts as allowed
    int s = socket(AF_INET, SOCK_STREAM, 0);
    if (s < 0) return fail();
    struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(9) };
    inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
    return (connect(s, (struct sockaddr *)&a, sizeof a) == 0 || errno == ECONNREFUSED) ? 0 : fail();
  }
  if (!strcmp(mode, "write")) { int fd = open(arg, O_WRONLY | O_CREAT | O_TRUNC, 0600); return fd >= 0 ? 0 : fail(); }
  if (!strcmp(mode, "read")) { int fd = open(arg, O_RDONLY); return fd >= 0 ? 0 : fail(); }
  if (!strcmp(mode, "mach")) { mach_port_t p; return bootstrap_look_up(bootstrap_port, arg, &p) == KERN_SUCCESS ? 0 : 1; }
  if (!strcmp(mode, "exec")) { char *a[] = { (char *)arg, "read", "/dev/null", NULL }; execv(arg, a); return fail(); } // a planted probe copy reads /dev/null
  if (!strcmp(mode, "kill-child")) { // a process that is not this one: the profile allows signals to self only
    pid_t c = fork();
    if (c < 0) return fail();
    if (c == 0) { sleep(2); _exit(0); } // never left behind: it ends on its own when the signal is refused
    int r = kill(c, SIGTERM) == 0 ? 0 : fail();
    int st; waitpid(c, &st, 0);
    return r;
  }
  if (!strcmp(mode, "spawn")) { // exec-setuid: 0 when the exec happened (whatever the child did), otherwise the refusal; child output discarded
    posix_spawn_file_actions_t fa;
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_addopen(&fa, 1, "/dev/null", O_WRONLY, 0);
    posix_spawn_file_actions_addopen(&fa, 2, "/dev/null", O_WRONLY, 0);
    pid_t p;
    char *a[] = { (char *)arg, "-Z", NULL }; // an invalid flag: the target prints its usage and reads nothing (review L7)
    int e = posix_spawn(&p, arg, &fa, NULL, a, environ);
    posix_spawn_file_actions_destroy(&fa);
    if (e) { errno = e; return fail(); }
    int st; waitpid(p, &st, 0);
    return 0;
  }
  return 2;
}
