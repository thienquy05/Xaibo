#!/bin/sh
# S18-T2 (plan v1-M "S18 spike plan", D-M-02): guarded disposable sign-in as the xaibo-s18 user. The owner runs it in a
# terminal (sudo); nothing here sends a model prompt. Every step runs as xaibo-s18 with a cleared environment, its own HOME and
# the pinned executables; the real-profile guard (snapshot/compare) surrounds each sign-in. Codex credentials go to a file in
# that user's home (cli_auth_credentials_store = "file"); updaters and telemetry are off.
#   sh spikes/s18/user-signin.sh seed | codex | claude | status
set -eu
U=xaibo-s18
UH=$(eval echo "~$U") # that user's home, resolved by the shell
CLAUDE=/usr/local/xaibo-s18/bin/claude
CODEX=/opt/homebrew/Caskroom/codex/0.160.0/bin/codex
cd "$(dirname "$0")/../.."
as() {
  sudo -u "$U" -H /usr/bin/env -i HOME="$UH" PATH=/usr/local/xaibo-s18/bin:/usr/bin:/bin TERM="${TERM:-xterm}" \
    DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    /bin/sh -c 'cd "$HOME" && exec "$@"' sh "$@"
}
case "${1:-}" in
  seed) as /bin/sh -c 'umask 077; mkdir -p .codex .claude; [ -e .codex/config.toml ] || printf "%s\n" "check_for_update_on_startup = false" "cli_auth_credentials_store = \"file\"" > .codex/config.toml; echo seeded' ;;
  codex) node spikes/shared/guard.ts snapshot s18-signin-codex; as "$CODEX" login; node spikes/shared/guard.ts compare s18-signin-codex ;;
  claude) node spikes/shared/guard.ts snapshot s18-signin-claude; as "$CLAUDE" auth login; node spikes/shared/guard.ts compare s18-signin-claude ;;
  status) as "$CODEX" login status >/dev/null 2>&1 && echo "codex: signed in" || echo "codex: not signed in"
          as "$CLAUDE" auth status >/dev/null 2>&1 && echo "claude: signed in" || echo "claude: not signed in" ;;
  *) echo "usage: $0 seed|codex|claude|status" >&2; exit 2 ;;
esac
