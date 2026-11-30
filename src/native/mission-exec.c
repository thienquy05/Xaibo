// XAIBO-PROD-636 (V1M-T05; plan v1-M, owner-approved design .handoff/v1m-t05-design.md, D-M-06): mission-exec, the only thing
// the owner's account may run as the hidden mission users (one sudoers drop-in, written by the owner). Installed root-owned at
// /Library/Application Support/Xaibo/mission-exec with a root-owned config beside it; Xaibo never installs or configures either.
//   probe                              identity, umask, owner paths readable or not, the configured persistence probes
//   run <lease> <contract> <cwd> [session]   exec a pinned executable with the contract's fixed argv and a fixed environment
//   watch <lease>                      heartbeat on stdin; EOF, silence or 'S' sweeps every process of this user
//   stop <lease>                       the same sweep on demand
//   kill <lease>                       freeze then KILL with no grace period and no resume (the fallback when a sweep stalls)
//   check <lease> <check-cmd> <snap>   V1M-T09: run an owner-installed check command under the pinned sandbox-exec profile
//   clean <lease>                      V1M-T09: remove the lease's check scratch without following links
// Because each user is exclusive to one lease, "every process of this uid" is exactly the lease's tree, whatever it detached,
// renamed or cleared. Review H1: mission code runs as the same uid and could freeze a sweep that walks a pid list, so production
// signals the whole uid in one kernel pass (__kill(-1, sig, 0): every process of the caller's uid except the caller), and stop
// and kill freeze the uid before anything else. Never a shell, never a free argument, never root. The XAIBO_TEST build (tests only, never packaged) runs
// as the current user: config and executables owned by that user, the config path from XAIBO_TEST_CONF, and the sweep selects
// processes by executable path under the config's test-root instead of by uid.
#include <CommonCrypto/CommonDigest.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <limits.h>
#include <poll.h>
#include <pwd.h>
#include <signal.h>
#include <sys/acl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <fts.h>
#include <time.h>
#include <unistd.h>

extern int csops(pid_t pid, unsigned int ops, void *useraddr, size_t usersize);
extern int __kill(int pid, int signum, int posix); // libsystem_kernel: posix=0 excludes the caller from pid -1
#define CS_OPS_STATUS 0
#define CS_PLATFORM_BINARY 0x04000000

#define MAX_CONF (64 * 1024)
#define MAX_FIELDS 48
#define MAX_CONTRACTS 16
#define MAX_ENV 16
#define MAX_PATHS 32
#define MAX_PROBES 8
#define MAX_DAEMONS 32
#ifndef MAX_PIDS /* XAIBO-PROD-666: CEILINGS.launcherPids; overridable only for the -DMAX_PIDS test build */
#define MAX_PIDS 16384
#endif
#define LIST_PIDS 16384 /* the kernel listing buffer */
static int overflowed; /* XAIBO-PROD-666: the last list() dropped a process (a filled buffer or past MAX_PIDS) */
#define PROBE_BYTES (64 * 1024)

struct contract { char *id, *sha, *exe; char *args[MAX_FIELDS]; int nargs; char *env[MAX_ENV]; int nenv; char *user_prefix; };
struct probe { char *name; char *argv[MAX_FIELDS]; int n; };
struct check_exe { char *id, *path, *sha, *execdir; };
struct check_cmd { char *id, *exe, *cwd; char *args[MAX_FIELDS]; int nargs; };
static struct {
  char *root; char *opath[MAX_PATHS + 1];
  struct contract c[MAX_CONTRACTS]; int nc;
  struct probe p[MAX_PROBES]; int np;
  char *daemon[MAX_DAEMONS]; int nd;
  long nproc, beat_ms; char *test_root, *test_excuse, *test_home;
  char *sbx_path, *sbx_sha, *prof_path, *prof_sha; long fsize, cpu;
  struct check_exe ce[16]; int nce;
  struct check_cmd cc[32]; int ncc;
} cfg;
static char conf_buf[MAX_CONF + 1];

static int frozen_uid; // set once stop/kill froze the uid: any refusal after that resumes it first (re-review D)
static void resume_uid(void);
static void refuse(const char *why) { if (frozen_uid) resume_uid(); fprintf(stderr, "refused %s\n", why); exit(2); }

#ifdef XAIBO_TEST
#define OWNER ((uid_t)getuid())
#else
#define OWNER ((uid_t)0)
#define CONFIG "/Library/Application Support/Xaibo/mission-exec.conf"
#endif

/* An extended ACL with any allow entry could grant write without mode bits (code review L). */
static int acl_allows(const char *p) {
  errno = 0;
  acl_t a = acl_get_link_np(p, ACL_TYPE_EXTENDED);
  if (!a) return errno != ENOENT; // no ACL at all; any other failure counts as unsafe
  acl_entry_t e;
  int found = 0;
  for (int id = ACL_FIRST_ENTRY; acl_get_entry(a, id, &e) == 0; id = ACL_NEXT_ENTRY) {
    acl_tag_t t;
    if (acl_get_tag_type(e, &t) == 0 && t == ACL_EXTENDED_ALLOW) { found = 1; break; }
  }
  acl_free(a);
  return found;
}

/* The file and every parent up to stop (exclusive; NULL: up to and including "/") are owned by OWNER or root and writable by
   nobody else, by mode bits or by an ACL. Path based: safe because every component is root-owned in production (no fexecve on macOS, review L11). */
static int secure_chain(const char *path, const char *stop, int want_file) {
  char p[PATH_MAX];
  if (strlen(path) >= sizeof p || path[0] != '/') return 0;
  strcpy(p, path);
  for (int first = 1;; first = 0) {
    struct stat st;
    if (lstat(p, &st) != 0) return 0;
    if (S_ISLNK(st.st_mode)) return 0;
    if (first && want_file && !S_ISREG(st.st_mode)) return 0;
    if (!first && !S_ISDIR(st.st_mode)) return 0;
    if (st.st_uid != OWNER && st.st_uid != 0) return 0;
    if (st.st_mode & 022) return 0;
    if (acl_allows(p)) return 0;
    if (strcmp(p, "/") == 0) return 1;
    char *slash = strrchr(p, '/');
    if (slash == p) p[1] = 0; else *slash = 0;
    if (stop && strcmp(p, stop) == 0) return 1;
  }
}

static int valid_id(const char *s, size_t max) {
  size_t n = strlen(s);
  if (n == 0 || n > max) return 0;
  for (size_t i = 0; i < n; i++) { char c = s[i]; if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.')) return 0; }
  return 1;
}

static long num(const char *s, long lo, long hi) {
  char *end; errno = 0;
  long v = strtol(s, &end, 10);
  if (errno || *end || end == s || v < lo || v > hi) refuse("config");
  return v;
}

static void load_config(void) {
#ifdef XAIBO_TEST
  const char *path = getenv("XAIBO_TEST_CONF");
  if (!path) refuse("config");
  char dir[PATH_MAX];
  if (strlen(path) >= sizeof dir) refuse("config");
  strcpy(dir, path);
  char *s = strrchr(dir, '/'); if (!s || s == dir) refuse("config"); *s = 0;
  s = strrchr(dir, '/'); if (!s || s == dir) refuse("config"); *s = 0; // check the file and its folder
  if (!secure_chain(path, dir, 1)) refuse("config");
#else
  const char *path = CONFIG;
  if (!secure_chain(path, NULL, 1)) refuse("config");
#endif
  int fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  if (fd < 0) refuse("config");
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || (st.st_uid != OWNER && st.st_uid != 0) || (st.st_mode & 022) || st.st_size > MAX_CONF) refuse("config");
  ssize_t n = read(fd, conf_buf, MAX_CONF);
  close(fd);
  if (n < 0 || n != st.st_size) refuse("config");
  conf_buf[n] = 0;
  if (strlen(conf_buf) != (size_t)n) refuse("config");
  cfg.nproc = 256; cfg.beat_ms = 3000;
  for (char *line = conf_buf, *next; line && *line; line = next) {
    next = strchr(line, '\n');
    if (next) *next++ = 0;
    if (!*line || *line == '#') continue;
    char *f[MAX_FIELDS + 4]; int nf = 0;
    for (char *t = line, *e; t; t = e) { e = strchr(t, '\t'); if (e) *e++ = 0; if (nf >= MAX_FIELDS + 4) refuse("config"); f[nf++] = t; }
    for (int i = 0; i < nf; i++) for (const char *c = f[i]; *c; c++) if ((unsigned char)*c < 0x20 || *c == 0x7f) refuse("config");
    if (!strcmp(f[0], "root") && nf == 2 && f[1][0] == '/') { if (cfg.root) refuse("config"); cfg.root = f[1]; } // V1M-T17f5 code review 1: one root
    else if (!strcmp(f[0], "owner-path") && nf == 3 && f[2][0] == '/') { long i = num(f[1], 1, MAX_PATHS); if (cfg.opath[i]) refuse("config"); cfg.opath[i] = f[2]; }
    else if (!strcmp(f[0], "contract") && nf >= 4 && nf - 4 <= MAX_FIELDS - 1 && cfg.nc < MAX_CONTRACTS) {
      struct contract *k = &cfg.c[cfg.nc++];
      if (!valid_id(f[1], 64) || strlen(f[2]) != 64 || f[3][0] != '/') refuse("config");
      for (const char *h = f[2]; *h; h++) if (!((*h >= '0' && *h <= '9') || (*h >= 'a' && *h <= 'f'))) refuse("config");
      for (int i = 0; i < cfg.nc - 1; i++) if (!strcmp(cfg.c[i].id, f[1])) refuse("config");
      k->id = f[1]; k->sha = f[2]; k->exe = f[3];
      for (int i = 4; i < nf; i++) {
        const char *m = strstr(f[i], "{claimed-rules}");
        if (m && strstr(m + 1, "{claimed-rules}")) refuse("config"); // code review F3: one marker, rendered once
        k->args[k->nargs++] = f[i];
      }
    } else if (!strcmp(f[0], "env") && nf == 3) {
      struct contract *k = NULL;
      for (int i = 0; i < cfg.nc; i++) if (!strcmp(cfg.c[i].id, f[1])) k = &cfg.c[i];
      const char *eq = strchr(f[2], '=');
      if (!k || !eq || eq == f[2] || k->nenv >= MAX_ENV) refuse("config");
      for (const char *c = f[2]; c < eq; c++) if (!((*c >= 'A' && *c <= 'Z') || *c == '_' || (c > f[2] && *c >= '0' && *c <= '9'))) refuse("config");
      static const char *fixed[] = { "HOME=", "PATH=", "TMPDIR=", "XAIBO_LEASE=" };
      for (int i = 0; i < 4; i++) if (!strncmp(f[2], fixed[i], strlen(fixed[i]))) refuse("config");
      k->env[k->nenv++] = f[2];
    } else if (!strcmp(f[0], "probe-cmd") && nf >= 3 && nf - 2 <= MAX_FIELDS - 1 && cfg.np < MAX_PROBES && valid_id(f[1], 32) && f[2][0] == '/') {
      struct probe *p = &cfg.p[cfg.np++];
      p->name = f[1];
      for (int i = 2; i < nf; i++) p->argv[p->n++] = f[i];
      p->argv[p->n] = NULL;
    } else if (!strcmp(f[0], "daemon") && nf == 2 && f[1][0] == '/' && cfg.nd < MAX_DAEMONS) cfg.daemon[cfg.nd++] = f[1];
    else if (!strcmp(f[0], "contract-user") && nf == 3 && valid_id(f[2], 32)) { // V1M-T08 code review: a contract runs only as its role's users
      struct contract *k = NULL;
      for (int i = 0; i < cfg.nc; i++) if (!strcmp(cfg.c[i].id, f[1])) k = &cfg.c[i];
      if (!k || k->user_prefix) refuse("config");
      for (int i = 0; i < cfg.nc; i++) { // re-review B-1: strncmp matches by prefix, so no role's prefix may start another's
        const char *o2 = cfg.c[i].user_prefix;
        if (!o2 || !strcmp(o2, f[2])) continue;
        size_t m = strlen(o2) < strlen(f[2]) ? strlen(o2) : strlen(f[2]);
        if (!strncmp(o2, f[2], m)) refuse("config");
      }
      k->user_prefix = f[2];
    }
    else if (!strcmp(f[0], "nproc") && nf == 2) cfg.nproc = num(f[1], 16, 100000);
    else if (!strcmp(f[0], "sandbox-exec") && nf == 3 && f[1][0] == '/' && strlen(f[2]) == 64) { if (cfg.sbx_path) refuse("config"); cfg.sbx_path = f[1]; cfg.sbx_sha = f[2]; } // V1M-T17f5: one pin
    else if (!strcmp(f[0], "check-profile") && nf == 3 && f[1][0] == '/' && strlen(f[2]) == 64) { if (cfg.prof_path) refuse("config"); cfg.prof_path = f[1]; cfg.prof_sha = f[2]; } // V1M-T17f5: one pin
    else if (!strcmp(f[0], "check-exe") && nf == 5 && cfg.nce < 16 && valid_id(f[1], 64) && f[2][0] == '/' && strlen(f[3]) == 64 && f[4][0] == '/') {
      for (int i = 0; i < cfg.nce; i++) if (!strcmp(cfg.ce[i].id, f[1])) refuse("config"); // code review L-12
      cfg.ce[cfg.nce++] = (struct check_exe){ f[1], f[2], f[3], f[4] };
    } else if (!strcmp(f[0], "check-cmd") && nf >= 4 && nf - 4 <= MAX_FIELDS - 1 && cfg.ncc < 32 && valid_id(f[1], 64) && valid_id(f[2], 64) && f[3][0] != '/' && !strstr(f[3], "..")) {
      for (int i = 0; i < cfg.ncc; i++) if (!strcmp(cfg.cc[i].id, f[1])) refuse("config"); // code review L-12
      struct check_cmd *k = &cfg.cc[cfg.ncc++];
      k->id = f[1]; k->exe = f[2]; k->cwd = f[3];
      for (int i = 4; i < nf; i++) k->args[k->nargs++] = f[i];
    } else if (!strcmp(f[0], "check-limits") && nf == 3) { if (cfg.fsize) refuse("config"); cfg.fsize = num(f[1], 1 << 20, 1L << 40); cfg.cpu = num(f[2], 1, 86400); } // code review 2: one limit line
    else if (!strcmp(f[0], "beat-timeout-ms") && nf == 2) cfg.beat_ms = num(f[1], 100, 60000);
#ifdef XAIBO_TEST
    else if (!strcmp(f[0], "test-root") && nf == 2 && f[1][0] == '/') cfg.test_root = f[1];
    else if (!strcmp(f[0], "test-excuse") && nf == 2 && f[1][0] == '/') cfg.test_excuse = f[1]; // stands in for a platform daemon
    else if (!strcmp(f[0], "test-home") && nf == 2 && f[1][0] == '/') cfg.test_home = f[1]; // the home the memory check looks at
#endif
    else refuse("config");
  }
  if (!cfg.root) refuse("config");
#ifdef XAIBO_TEST
  if (!cfg.test_root) refuse("config");
#endif
}

/* ---- the sweep ---- */
static int selected(pid_t pid) {
#ifdef XAIBO_TEST
  char path[PROC_PIDPATHINFO_MAXSIZE];
  if (proc_pidpath(pid, path, sizeof path) <= 0) return 0;
  size_t n = strlen(cfg.test_root);
  return strncmp(path, cfg.test_root, n) == 0 && path[n] == '/';
#else
  (void)pid;
  return 1;
#endif
}

static int list(pid_t *out) {
  static pid_t buf[LIST_PIDS];
  int n = 0;
  overflowed = 0;
#ifdef XAIBO_TEST
  int bytes = proc_listpids(PROC_ALL_PIDS, 0, buf, sizeof buf);
  int k = bytes > 0 ? bytes / (int)sizeof(pid_t) : 0;
  if (bytes <= 0 || bytes >= (int)sizeof buf) overflowed = 1; /* security review L2: an error is unknown, never an empty list */
#else
  int b1 = proc_listpids(PROC_UID_ONLY, getuid(), buf, sizeof buf / 2);
  int k1 = b1 > 0 ? b1 / (int)sizeof(pid_t) : 0;
  int b2 = proc_listpids(PROC_RUID_ONLY, getuid(), buf + k1, sizeof buf / 2);
  int k = k1 + (b2 > 0 ? b2 / (int)sizeof(pid_t) : 0);
  if (b1 <= 0 || b2 <= 0 || b1 >= (int)(sizeof buf / 2) || b2 >= (int)(sizeof buf / 2)) overflowed = 1; /* the launcher matches both queries itself */
#endif
  pid_t self = getpid();
  for (int i = 0; i < k; i++) {
    pid_t p = buf[i];
    if (p <= 1 || p == self || !selected(p)) continue;
    int dup = 0;
    for (int j = 0; j < n; j++) if (out[j] == p) { dup = 1; break; }
    if (!dup) { if (n < MAX_PIDS) out[n++] = p; else overflowed = 1; }
  }
  return n;
}

/* An allowlisted system daemon: exact executable path from the root-owned config, parent launchd, platform-signed (review M4). */
static int excused(pid_t pid) {
  char path[PROC_PIDPATHINFO_MAXSIZE];
  struct proc_bsdinfo bi;
  uint32_t flags = 0;
  if (proc_pidpath(pid, path, sizeof path) <= 0) return 0;
#ifdef XAIBO_TEST
  if (cfg.test_excuse && !strcmp(path, cfg.test_excuse)) return 1;
#endif
  int listed = 0;
  for (int i = 0; i < cfg.nd; i++) if (!strcmp(cfg.daemon[i], path)) listed = 1;
  if (!listed) return 0;
  if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &bi, sizeof bi) != (int)sizeof bi || bi.pbi_ppid != 1) return 0;
  return csops(pid, CS_OPS_STATUS, &flags, sizeof flags) == 0 && (flags & CS_PLATFORM_BINARY);
}

static long ms_now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000L + t.tv_nsec / 1000000L; }

static void clean_path(char *s) { for (; *s; s++) if ((unsigned char)*s < 0x20 || *s == 0x7f) *s = '?'; }

#ifdef XAIBO_TEST
static char self_exe[PROC_PIDPATHINFO_MAXSIZE];
/* Test build: the selected processes one by one. Other launcher instances get only KILL, so two concurrent sweeps never freeze
   each other (review M3); production needs no exception because one kernel pass reaches every other process at once. */
static void sig_all(int sig) {
  static pid_t pids[MAX_PIDS];
  if (!self_exe[0]) proc_pidpath(getpid(), self_exe, sizeof self_exe);
  int n = list(pids);
  for (int i = 0; i < n; i++) {
    if (sig != SIGKILL) {
      char path[PROC_PIDPATHINFO_MAXSIZE];
      if (proc_pidpath(pids[i], path, sizeof path) > 0 && !strcmp(path, self_exe)) continue;
    }
    kill(pids[i], sig);
  }
}
#else
static void sig_all(int sig) { __kill(-1, sig, 0); }
#endif
static void resume_uid(void) {
#ifndef XAIBO_TEST
  __kill(-1, SIGCONT, 0);
#endif
}

/* Stop every process of the user until a pass finds nothing new (forks during a pass are caught by the next one, review M5). */
static void freeze(void) {
  static pid_t pids[MAX_PIDS];
  long t0 = ms_now();
  int last = -1;
  for (int round = 0; ms_now() - t0 < 1000; round++) {
    sig_all(SIGSTOP);
    usleep(3000);
    int n = list(pids);
    if (round > 0 && n == last) break;
    last = n;
  }
}

static int left_unexcused(void) {
  static pid_t pids[MAX_PIDS];
  int n = list(pids), left = 0;
  for (int i = 0; i < n; i++) if (!excused(pids[i])) left++;
  return left;
}

/* graceful: TERM (after a freeze, so nothing forks past it), resume, wait, freeze again; then KILL until none is left. */
static int sweep(const char *reason, int graceful) {
  static pid_t pids[MAX_PIDS];
  freeze();
  if (graceful) {
    sig_all(SIGTERM);
    sig_all(SIGCONT);
    long t1 = ms_now();
    while (left_unexcused() && ms_now() - t1 < 1200) usleep(20000);
    freeze();
  }
  long t2 = ms_now();
  while (left_unexcused() && ms_now() - t2 < 1500) { sig_all(SIGKILL); usleep(20000); }
  sig_all(SIGCONT); // re-review A: excused daemons must not stay frozen; anything else still here is reported below
  int n = list(pids), survivors = 0;
  for (int i = 0; i < n; i++) {
    if (excused(pids[i])) { printf("excused\t%d\n", (int)pids[i]); continue; }
    char path[PROC_PIDPATHINFO_MAXSIZE] = "?";
    proc_pidpath(pids[i], path, sizeof path);
    clean_path(path);
    printf("survivor\t%d\t%s\n", (int)pids[i], path);
    survivors++;
  }
  if (overflowed) { printf("survivor\t0\toverflow\n"); survivors++; } /* XAIBO-PROD-666: an unlisted process is never clean */
  printf("swept\t%d\t%s\n", survivors, reason);
  fflush(stdout);
  return survivors;
}

static void ignore_signals(void) {
  int ign[] = { SIGTERM, SIGHUP, SIGINT, SIGQUIT, SIGPIPE, SIGTSTP, SIGTTIN, SIGTTOU, SIGUSR1, SIGUSR2 };
  for (size_t i = 0; i < sizeof ign / sizeof ign[0]; i++) signal(ign[i], SIG_IGN);
}

/* ---- probe ---- */
static void probe_section(struct probe *p) {
  char uid[16], *argv[MAX_FIELDS + 1], subst[MAX_FIELDS][PATH_MAX];
  snprintf(uid, sizeof uid, "%u", (unsigned)getuid());
  for (int i = 0; i < p->n; i++) {
    const char *at = strstr(p->argv[i], "{uid}");
    if (at && strlen(p->argv[i]) + strlen(uid) < PATH_MAX) {
      snprintf(subst[i], PATH_MAX, "%.*s%s%s", (int)(at - p->argv[i]), p->argv[i], uid, at + 5);
      argv[i] = subst[i];
    } else argv[i] = p->argv[i];
  }
  argv[p->n] = NULL;
  int fds[2];
  static char out[PROBE_BYTES];
  size_t len = 0;
  int code = -1;
  if (pipe(fds) == 0) {
    pid_t c = fork();
    if (c == 0) {
      int null = open("/dev/null", O_RDONLY);
      dup2(null, 0); dup2(fds[1], 1); dup2(fds[1], 2);
      close(fds[0]); close(fds[1]);
      char *envp[] = { "PATH=/usr/bin:/bin", NULL };
      execve(argv[0], argv, envp);
      _exit(127);
    }
    close(fds[1]);
    long end = ms_now() + 5000;
    int over = 0;
    if (c > 0) {
      for (;;) {
        struct pollfd pf = { fds[0], POLLIN, 0 };
        long left = end - ms_now();
        if (left <= 0) { over = 1; break; }
        int r = poll(&pf, 1, (int)left);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) { over = 1; break; }
        ssize_t k = read(fds[0], out + len, sizeof out - len);
        if (k == 0) break;
        if (k < 0) { if (errno == EINTR) continue; break; }
        len += (size_t)k;
        if (len == sizeof out) { over = 1; break; }
      }
      if (over) kill(c, SIGKILL);
      int st;
      while (waitpid(c, &st, 0) < 0 && errno == EINTR) {}
      code = over ? -1 : WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st);
    }
    close(fds[0]);
  }
  printf("section\t%s\t%d\t%zu\n", p->name, code, len);
  fwrite(out, 1, len, stdout);
  printf("\n");
}

static int probe(void) {
  struct passwd *pw = getpwuid(getuid());
  if (!pw) refuse("user");
  printf("uid=%u\ngid=%u\ngroups=", (unsigned)getuid(), (unsigned)getgid());
  int groups[64], ng = 64;
  if (getgrouplist(pw->pw_name, (int)pw->pw_gid, groups, &ng) < 0) ng = 0;
  for (int i = 0; i < ng; i++) printf(i ? ",%d" : "%d", groups[i]);
  mode_t m = umask(077); // main set it: this is the umask run applies to every launch
  printf("\numask=%04o\n", (unsigned)m);
  for (int i = 1; i <= MAX_PATHS; i++) {
    if (!cfg.opath[i]) continue;
    int fd = open(cfg.opath[i], O_RDONLY | O_NONBLOCK);
    printf("path\t%d\t%s\n", i, fd >= 0 ? "readable" : "unreadable");
    if (fd >= 0) close(fd);
  }
  static pid_t pids[MAX_PIDS]; // review H5: the launcher's own verdict per process, by real path, launchd parent and signature
  int n = list(pids);
  for (int i = 0; i < n; i++) {
    char path[PROC_PIDPATHINFO_MAXSIZE] = "?";
    proc_pidpath(pids[i], path, sizeof path);
    clean_path(path);
    printf("proc\t%d\t%s\t%s\n", (int)pids[i], excused(pids[i]) ? "excused" : "foreign", path);
  }
  if (overflowed) printf("proc\t0\tforeign\toverflow\n"); /* XAIBO-PROD-666: survivors() then names 'overflow' (contaminated) */
  fflush(stdout);
  for (int i = 0; i < cfg.np; i++) probe_section(&cfg.p[i]);
  fflush(stdout);
  return 0;
}

/* ---- run ---- */
#define MAX_CLAIMS 512
#define MAX_CLAIM_LEN 512
/* V1M-T07 (XAIBO-PROD-638, review H1): a claimed path the launcher renders into the inline settings: [A-Za-z0-9._/-], no leading
   '/' or '-', no trailing '/', no '//', no '.' or '..' segment. Anything else is refused (the scheduler parks such tasks). */
static int valid_claim(const char *p) {
  size_t n = strlen(p);
  if (n == 0 || n > MAX_CLAIM_LEN || p[0] == '/' || p[0] == '-' || p[n - 1] == '/' || strstr(p, "//") || !strchr(p, '/')) return 0; // code review F2: no slash would match at any depth
  for (size_t i = 0; i < n; i++) { char c = p[i]; if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '/' || c == '-')) return 0; }
  for (const char *s = p; s; ) {
    const char *e = strchr(s, '/');
    size_t len = e ? (size_t)(e - s) : strlen(s);
    if ((len == 1 && s[0] == '.') || (len == 2 && s[0] == '.' && s[1] == '.')) return 0;
    s = e ? e + 1 : NULL;
  }
  return 1;
}
/* ',"Edit(p)","Write(p)"' per path, in place of the {claimed-rules} marker (the same text main renders, claude.ts renderSettings). */
static char *render_rules(const char *arg, char **paths, int np) {
  const char *m = strstr(arg, "{claimed-rules}");
  size_t need = strlen(arg) + 1;
  for (int i = 0; i < np; i++) need += 2 * strlen(paths[i]) + 20;
  char *out = malloc(need);
  if (!out) refuse("memory");
  size_t at = (size_t)(m - arg);
  memcpy(out, arg, at);
  out[at] = 0;
  for (int i = 0; i < np; i++) { strcat(out, ",\"Edit("); strcat(out, paths[i]); strcat(out, ")\",\"Write("); strcat(out, paths[i]); strcat(out, ")\""); }
  strcat(out, m + strlen("{claimed-rules}"));
  return out;
}
static int is_uuid(const char *s) {
  if (strlen(s) != 36) return 0;
  for (int i = 0; i < 36; i++) {
    if (i == 8 || i == 13 || i == 18 || i == 23) { if (s[i] != '-') return 0; }
    else if (!((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f'))) return 0;
  }
  return 1;
}

static int hash_ok(const char *exe, const char *want) {
  int fd = open(exe, O_RDONLY | O_NOFOLLOW);
  if (fd < 0) return 0;
  struct stat st;
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) { close(fd); return 0; }
  CC_SHA256_CTX ctx; CC_SHA256_Init(&ctx);
  static unsigned char buf[1 << 16];
  ssize_t k;
  while ((k = read(fd, buf, sizeof buf)) > 0) CC_SHA256_Update(&ctx, buf, (CC_LONG)k);
  close(fd);
  if (k < 0) return 0;
  unsigned char d[CC_SHA256_DIGEST_LENGTH]; CC_SHA256_Final(d, &ctx);
  char hex[65];
  for (int i = 0; i < 32; i++) snprintf(hex + 2 * i, 3, "%02x", d[i]);
  return strcmp(hex, want) == 0;
}

static int run(int argc, char **argv) {
  if (argc < 5) refuse("usage");
  const char *lease = argv[2], *cwd = argv[4], *session = NULL;
  if (!valid_id(lease, 64) || strchr(lease, '.')) refuse("lease");
  struct contract *k = NULL;
  for (int i = 0; i < cfg.nc; i++) if (!strcmp(cfg.c[i].id, argv[3])) k = &cfg.c[i];
  if (!k) refuse("contract");
#ifndef XAIBO_TEST
  // re-review B-1: sudo -u <principal> runs the (non-setuid) launcher as the principal, so getuid() is the account the agent runs as
  { struct passwd *who = getpwuid(getuid()); if (!k->user_prefix || !who || strncmp(who->pw_name, k->user_prefix, strlen(k->user_prefix)) != 0) refuse("user"); }
#endif
  int wants = 0, rules = 0;
  for (int i = 0; i < k->nargs; i++) { if (!strcmp(k->args[i], "{session}")) wants = 1; if (strstr(k->args[i], "{claimed-rules}")) rules = 1; }
  int next = 5;
  if (wants) { if (argc < 6 || !is_uuid(argv[5])) refuse("session"); session = argv[5]; next = 6; }
  char **paths = argv + next;
  int nclaims = argc - next;
  if (nclaims > 0 && !rules) refuse("usage");
  if (nclaims > MAX_CLAIMS) refuse("paths");
  for (int i = 0; i < nclaims; i++) if (!valid_claim(paths[i])) refuse("paths");
  char real[PATH_MAX], root[PATH_MAX];
  if (cwd[0] != '/' || !realpath(cwd, real) || strcmp(real, cwd) != 0 || !realpath(cfg.root, root)) refuse("cwd");
  size_t rn = strlen(root);
  if (strncmp(real, root, rn) != 0 || real[rn] != '/' || real[rn + 1] == 0) refuse("cwd");
  if (chdir(real) != 0) refuse("cwd");
  char here[PATH_MAX];
  int dfd = open(".", O_RDONLY | O_DIRECTORY);
  if (dfd < 0 || fcntl(dfd, F_GETPATH, here) < 0 || strcmp(here, real) != 0) refuse("cwd");
  close(dfd);
  /* V1M-T07 review M2/H5: just before exec, as the mission user: no local settings (setting-sources local would load them), no
     .claude link, and no user-level memory file that could import outside content */
  struct stat ls;
  if (lstat(".claude", &ls) == 0 && (S_ISLNK(ls.st_mode) || !S_ISDIR(ls.st_mode))) refuse("local-settings");
  if (lstat(".claude/settings.local.json", &ls) == 0) refuse("local-settings");
  {
    struct passwd *who = getpwuid(getuid());
#ifdef XAIBO_TEST
    const char *h = cfg.test_home;
#else
    const char *h = who ? who->pw_dir : NULL;
#endif
    char mem[PATH_MAX];
    if (!h || snprintf(mem, sizeof mem, "%s/.claude/CLAUDE.md", h) >= (int)sizeof mem) refuse("memory");
    if (lstat(mem, &ls) == 0) refuse("memory");
    if (snprintf(mem, sizeof mem, "%s/.claude/rules", h) >= (int)sizeof mem || lstat(mem, &ls) == 0) refuse("memory"); // code review F4
    (void)who;
  }
#ifdef XAIBO_TEST
  if (!secure_chain(k->exe, cfg.test_root, 1)) refuse("exe");
#else
  if (!secure_chain(k->exe, NULL, 1)) refuse("exe");
#endif
  if (!hash_ok(k->exe, k->sha)) refuse("hash");
  struct passwd *pw = getpwuid(getuid());
  char tmp[PATH_MAX];
  if (!pw || !confstr(_CS_DARWIN_USER_TEMP_DIR, tmp, sizeof tmp)) refuse("user");
  static char home[PATH_MAX + 8], tmpdir[PATH_MAX + 8], lv[96];
  snprintf(home, sizeof home, "HOME=%s", pw->pw_dir);
  snprintf(tmpdir, sizeof tmpdir, "TMPDIR=%s", tmp);
  snprintf(lv, sizeof lv, "XAIBO_LEASE=%s", lease);
  char *envp[MAX_ENV + 5]; int ne = 0;
  envp[ne++] = home; envp[ne++] = "PATH=/usr/bin:/bin"; envp[ne++] = tmpdir; envp[ne++] = lv;
  for (int i = 0; i < k->nenv; i++) envp[ne++] = k->env[i];
  envp[ne] = NULL;
  char *av[MAX_FIELDS + 2]; int na = 0;
  av[na++] = k->exe;
  for (int i = 0; i < k->nargs; i++) av[na++] = !strcmp(k->args[i], "{session}") ? (char *)session : strstr(k->args[i], "{claimed-rules}") ? render_rules(k->args[i], paths, nclaims) : k->args[i];
  av[na] = NULL;
  struct rlimit cur, np = { (rlim_t)cfg.nproc, (rlim_t)cfg.nproc };
  if (getrlimit(RLIMIT_NPROC, &cur) == 0 && cur.rlim_max != RLIM_INFINITY && np.rlim_max > cur.rlim_max) np.rlim_cur = np.rlim_max = cur.rlim_max;
  if (setrlimit(RLIMIT_NPROC, &np) != 0) refuse("limits");
  if (setsid() < 0) { // already a group leader: run in a child that can start its own session, and pass on its status
    pid_t c = fork();
    if (c < 0) refuse("fork");
    if (c > 0) { int st; while (waitpid(c, &st, 0) < 0 && errno == EINTR) {} _exit(WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st)); }
    if (setsid() < 0) _exit(2);
  }
  execve(k->exe, av, envp);
  refuse("exec");
  return 2;
}

/* ---- watch ---- */
static int watch(int argc, char **argv) {
  if (argc != 3) refuse("usage");
  if (!valid_id(argv[2], 64) || strchr(argv[2], '.')) refuse("lease");
  ignore_signals();
  printf("ready\n");
  fflush(stdout);
  const char *why = "eof";
  for (;;) {
    struct pollfd pf = { 0, POLLIN, 0 };
    int r = poll(&pf, 1, (int)cfg.beat_ms);
    if (r < 0 && errno == EINTR) continue;
    if (r == 0) { why = "silent"; break; }
    if (r < 0) break;
    char b[64];
    ssize_t k = read(0, b, sizeof b);
    if (k < 0 && errno == EINTR) continue;
    if (k <= 0) break;
    int stop = 0;
    for (ssize_t i = 0; i < k; i++) {
      if (b[i] == 'B') { printf("beat\n"); fflush(stdout); }
      else if (b[i] == 'S') stop = 1;
    }
    if (stop) { why = "stop"; break; }
  }
  return sweep(why, !strcmp(why, "stop")) ? 3 : 0; // re-review B: without main, no TERM grace that resumes the uid
}

/* ---- check (V1M-T09) ---- */
/* Code review M-5: <root>/scratch is installed by the owner, sticky, owned by root or the mission root's owner, not group-owned writable
   without the sticky bit; nobody but its owner can rename or plant entries a check user's clean would follow. */
static int scratch_parent_ok(const char *dir) {
  struct stat st, rs;
  char root[PATH_MAX];
  if (lstat(dir, &st) != 0 || !S_ISDIR(st.st_mode) || !(st.st_mode & S_ISVTX)) return 0;
  if (!realpath(cfg.root, root) || lstat(root, &rs) != 0) return 0; // re-review: the resolved root's owner, never a link's
  return st.st_uid == 0 || st.st_uid == rs.st_uid;
}

/* A pinned file: in production root-owned in root-owned folders; in the test build owned by the test user (checks its own folder). */
static int pinned(const char *p, const char *sha) {
#ifdef XAIBO_TEST
  char d[PATH_MAX];
  if (strlen(p) >= sizeof d) return 0;
  strcpy(d, p);
  char *s = strrchr(d, '/'); if (!s || s == d) return 0; *s = 0;
  s = strrchr(d, '/'); if (s && s != d) *s = 0;
  if (!secure_chain(p, d, 1)) return 0;
#else
  if (!secure_chain(p, NULL, 1)) return 0;
#endif
  return hash_ok(p, sha);
}

static int check(int argc, char **argv) {
  if (argc != 5) refuse("usage");
  const char *lease = argv[2], *name = argv[4];
  if (!valid_id(lease, 64) || strchr(lease, '.')) refuse("lease");
  struct check_cmd *k = NULL; struct check_exe *x = NULL;
  for (int i = 0; i < cfg.ncc; i++) if (!strcmp(cfg.cc[i].id, argv[3])) k = &cfg.cc[i];
  if (k) for (int i = 0; i < cfg.nce; i++) if (!strcmp(cfg.ce[i].id, k->exe)) x = &cfg.ce[i];
  if (!k || !x || !cfg.sbx_path || !cfg.prof_path) refuse("contract");
  if (!cfg.fsize || !cfg.cpu) refuse("limits"); // code review L-4: no check runs without file-size and CPU limits
  size_t nl = strlen(name);
  if (nl < 16 || nl > 64) refuse("snapshot");
  for (size_t i = 0; i < nl; i++) if (!((name[i] >= 'a' && name[i] <= 'z') || (name[i] >= '0' && name[i] <= '9'))) refuse("snapshot");
  char root[PATH_MAX], snap[PATH_MAX], real[PATH_MAX], cwd[PATH_MAX], scratch[PATH_MAX], dir[PATH_MAX];
  if (!realpath(cfg.root, root)) refuse("snapshot");
  if (snprintf(snap, sizeof snap, "%s/snapshots/%s", root, name) >= (int)sizeof snap) refuse("snapshot");
  struct stat st;
  /* the executed snapshot: a real folder, not the check user's, writable by nobody else (review M1) */
  if (lstat(snap, &st) != 0 || !S_ISDIR(st.st_mode) || (st.st_mode & 022)) refuse("snapshot");
#ifndef XAIBO_TEST
  if (st.st_uid == getuid()) refuse("snapshot");
#endif
  if (!realpath(snap, real) || strcmp(real, snap) != 0) refuse("snapshot");
  if (strcmp(k->cwd, ".") == 0) strcpy(cwd, snap);
  else if (snprintf(cwd, sizeof cwd, "%s/%s", snap, k->cwd) >= (int)sizeof cwd) refuse("cwd");
  if (!realpath(cwd, real) || strcmp(real, cwd) != 0) refuse("cwd");
  /* code review M-5/L-1: the scratch parent is the owner-installed sticky folder; the lease's scratch is created fresh by the check user */
  if (snprintf(dir, sizeof dir, "%s/scratch", root) >= (int)sizeof dir || snprintf(scratch, sizeof scratch, "%s/%s", dir, lease) >= (int)sizeof scratch) refuse("scratch");
  if (!scratch_parent_ok(dir)) refuse("scratch");
  if (mkdir(scratch, 0700) != 0) refuse("scratch");
  if (lstat(scratch, &st) != 0 || !S_ISDIR(st.st_mode) || st.st_uid != getuid()) refuse("scratch");
  if (!pinned(cfg.sbx_path, cfg.sbx_sha) || !pinned(cfg.prof_path, cfg.prof_sha) || !pinned(x->path, x->sha)) refuse("exe");
  /* code review M-1: EXECDIR is a pinned, root-owned folder that holds the executable; never "/" and never above the mission root */
  {
    size_t el = strlen(x->execdir);
    char ed[PATH_MAX];
    if (el < 2 || x->execdir[el - 1] == '/' || !realpath(x->execdir, ed) || strcmp(ed, x->execdir) != 0) refuse("exe");
    if (strncmp(x->path, x->execdir, el) != 0 || x->path[el] != '/') refuse("exe");
    if (strncmp(root, x->execdir, el) == 0 && (root[el] == '/' || root[el] == 0)) refuse("exe");
#ifdef XAIBO_TEST
    if (!secure_chain(x->execdir, cfg.test_root, 0) && strcmp(x->execdir, cfg.test_root) != 0) refuse("exe");
#else
    if (!secure_chain(x->execdir, NULL, 0)) refuse("exe");
#endif
  }
  /* parameters only from config and the fixed paths: SNAPSHOT, SCRATCH, EXE, EXECDIR, and the mission root's ancestors for metadata */
  static char ps[PATH_MAX + 16], pc[PATH_MAX + 16], pe[PATH_MAX + 16], pd[PATH_MAX + 16], pp[PATH_MAX + 16], pq[PATH_MAX + 16], anc[8][PATH_MAX + 16];
  snprintf(ps, sizeof ps, "SNAPSHOT=%s", snap); snprintf(pc, sizeof pc, "SCRATCH=%s", scratch);
  snprintf(pe, sizeof pe, "EXE=%s", x->path); snprintf(pd, sizeof pd, "EXECDIR=%s", x->execdir);
  snprintf(pp, sizeof pp, "SNAPPARENT=%s/snapshots", root); snprintf(pq, sizeof pq, "SCRATCHPARENT=%s", dir); // code review M-2
  char *av[MAX_FIELDS + 44]; int na = 0;
  av[na++] = cfg.sbx_path; av[na++] = "-f"; av[na++] = cfg.prof_path;
  av[na++] = "-D"; av[na++] = ps; av[na++] = "-D"; av[na++] = pc; av[na++] = "-D"; av[na++] = pe; av[na++] = "-D"; av[na++] = pd;
  av[na++] = "-D"; av[na++] = pp; av[na++] = "-D"; av[na++] = pq;
  {
    char pre[PATH_MAX]; size_t at = 0; int i = 0;
    for (const char *c = root + 1; i < 8; c++) {
      if (*c == '/' || *c == 0) {
        at = (size_t)(c - root);
        memcpy(pre, root, at); pre[at] = 0;
        snprintf(anc[i], sizeof anc[i], "ANC%d=%s", i, pre); av[na++] = "-D"; av[na++] = anc[i]; i++;
        if (*c == 0) break;
      }
    }
    for (; i < 8; i++) { snprintf(anc[i], sizeof anc[i], "ANC%d=%s", i, root); av[na++] = "-D"; av[na++] = anc[i]; }
  }
  av[na++] = x->path;
  for (int i = 0; i < k->nargs; i++) av[na++] = k->args[i];
  av[na] = NULL;
  static char home[PATH_MAX + 8], tmp[PATH_MAX + 8];
  snprintf(home, sizeof home, "HOME=%s", scratch); snprintf(tmp, sizeof tmp, "TMPDIR=%s", scratch);
  char *envp[] = { "PATH=/usr/bin:/bin", home, tmp, "LANG=C", NULL };
  struct rlimit np = { (rlim_t)cfg.nproc, (rlim_t)cfg.nproc }, cur;
  if (getrlimit(RLIMIT_NPROC, &cur) == 0 && cur.rlim_max != RLIM_INFINITY && np.rlim_max > cur.rlim_max) np.rlim_cur = np.rlim_max = cur.rlim_max;
  if (setrlimit(RLIMIT_NPROC, &np) != 0) refuse("limits");
  if (cfg.fsize) { struct rlimit fs = { (rlim_t)cfg.fsize, (rlim_t)cfg.fsize }; if (setrlimit(RLIMIT_FSIZE, &fs) != 0) refuse("limits"); }
  if (cfg.cpu) { struct rlimit cp = { (rlim_t)cfg.cpu, (rlim_t)cfg.cpu }; if (setrlimit(RLIMIT_CPU, &cp) != 0) refuse("limits"); }
  if (chdir(cwd) != 0) refuse("cwd");
  if (setsid() < 0) {
    pid_t c = fork();
    if (c < 0) refuse("fork");
    if (c > 0) { int s; while (waitpid(c, &s, 0) < 0 && errno == EINTR) {} _exit(WIFEXITED(s) ? WEXITSTATUS(s) : 128 + WTERMSIG(s)); }
    if (setsid() < 0) _exit(2);
  }
  /* XAIBO-PROD-651 (V1M-T15f review H1/L5): the check's stderr goes to stdout (main reads stdout only), so its failures and the
     sandbox's denial text are visible; every refusal above stays on stderr, so a launcher refusal is exit 2 with no output. */
  if (dup2(STDOUT_FILENO, STDERR_FILENO) < 0) refuse("exec");
  execve(cfg.sbx_path, av, envp);
  refuse("exec");
  return 2;
}

/* Review M2: remove the lease's scratch as the check user, never following links (fts physical, one device). */
static int clean(int argc, char **argv) {
  if (argc != 3) refuse("usage");
  if (!valid_id(argv[2], 64) || strchr(argv[2], '.')) refuse("lease");
  char root[PATH_MAX], scratch[PATH_MAX];
  if (!realpath(cfg.root, root) || snprintf(scratch, sizeof scratch, "%s/scratch/%s", root, argv[2]) >= (int)sizeof scratch) refuse("scratch");
  struct stat st;
  if (lstat(scratch, &st) != 0) return errno == ENOENT ? 0 : (refuse("scratch"), 2);
  if (!S_ISDIR(st.st_mode) || st.st_uid != getuid()) refuse("scratch");
  char parent[PATH_MAX];
  if (snprintf(parent, sizeof parent, "%s/scratch", root) >= (int)sizeof parent || !scratch_parent_ok(parent)) refuse("scratch");
  char *paths[] = { scratch, NULL };
  /* fts changes directory as it descends (no FTS_NOCHDIR): unlinks are relative, so deep trees and renamed parents cannot redirect them */
  FTS *t = fts_open(paths, FTS_PHYSICAL | FTS_XDEV, NULL);
  if (!t) refuse("clean");
  FTSENT *e;
  int bad = 0;
  while ((e = fts_read(t))) {
    switch (e->fts_info) {
      case FTS_D: chmod(e->fts_accpath, 0700); break;
      case FTS_DP: if (rmdir(e->fts_accpath) != 0) bad = 1; break;
      case FTS_DNR: case FTS_ERR: case FTS_NS: bad = 1; break;
      default: if (unlink(e->fts_accpath) != 0) bad = 1; break;
    }
  }
  fts_close(t);
  if (bad) refuse("clean");
  return 0;
}

#ifndef XAIBO_TEST
static int check_user(void) {
  struct passwd *pw = getpwuid(getuid());
  return pw && strncmp(pw->pw_name, "xaibo-check-", 12) == 0;
}
/* Review M4: only a mission user may run this; run as the owner, a sweep would end the owner's whole session. */
static int mission_user(void) {
  struct passwd *pw = getpwuid(getuid());
  if (!pw) return 0;
  const char *pre[] = { "xaibo-author-", "xaibo-reviewer-", "xaibo-check-" };
  for (int i = 0; i < 3; i++) {
    size_t n = strlen(pre[i]);
    if (strncmp(pw->pw_name, pre[i], n)) continue;
    const char *d = pw->pw_name + n;
    if (d[0] >= '1' && d[0] <= '9' && (d[1] == 0 || (d[1] >= '0' && d[1] <= '9' && d[2] == 0))) return 1;
  }
  return 0;
}
#endif

int main(int argc, char **argv) {
  umask(077);
  struct rlimit core = { 0, 0 };
  setrlimit(RLIMIT_CORE, &core);
  for (int fd = 3, max = getdtablesize(); fd < max; fd++) close(fd);
  if (getuid() == 0 || geteuid() == 0 || getuid() != geteuid() || getgid() != getegid()) refuse("root");
#ifndef XAIBO_TEST
  if (!mission_user()) refuse("user");
  if ((!strcmp(argc > 1 ? argv[1] : "", "check") || !strcmp(argc > 1 ? argv[1] : "", "clean")) && !check_user()) refuse("user"); // code review L-5
#endif
  if (argc < 2) refuse("usage");
  const char *sub = argv[1];
  int sweeping = !strcmp(sub, "stop") || !strcmp(sub, "kill");
  if (strcmp(sub, "probe") && strcmp(sub, "run") && strcmp(sub, "watch") && strcmp(sub, "check") && strcmp(sub, "clean") && !sweeping) refuse("usage");
  if (sweeping) {
    if (argc != 3 || !valid_id(argv[2], 64) || strchr(argv[2], '.')) refuse(argc != 3 ? "usage" : "lease");
    ignore_signals();
#ifndef XAIBO_TEST
    __kill(-1, SIGSTOP, 0); // review H1: freeze the uid before reading anything
    frozen_uid = 1;
#endif
  }
  load_config();
  if (!strcmp(sub, "probe")) { if (argc != 2) refuse("usage"); return probe(); }
  if (!strcmp(sub, "run")) return run(argc, argv);
  if (!strcmp(sub, "watch")) return watch(argc, argv);
  if (!strcmp(sub, "check")) return check(argc, argv);
  if (!strcmp(sub, "clean")) return clean(argc, argv);
  if (argc != 3) refuse("usage");
  if (!valid_id(argv[2], 64) || strchr(argv[2], '.')) refuse("lease");
  return sweep(sub, !strcmp(sub, "stop")) ? 3 : 0;
}
