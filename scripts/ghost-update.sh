#!/bin/bash
# Updates Ghost on the machine she runs on (HOSTING.md, step 8), with a safety copy and a way
# back. It's for the setup in HOSTING.md: a systemd service, run by its own user, from a clone.
#
#   sudo ghost-update v1.2.0       go to that version (a pre-release works the same way)
#   sudo ghost-update main         go to the newest release
#   sudo ghost-update status       what's running, and the last safety copy
#   sudo ghost-update back         return to the version before the last update
#
# Install it outside her folder, so it's still there on versions that don't have it, and so her
# user can't change something root runs:
#   sudo install -m 755 /opt/ghost/Ghost/scripts/ghost-update.sh /usr/local/bin/ghost-update
#
# It never prints .env or her log. Different paths or names: set these when running it, such as
# sudo GHOST_DIR=/srv/ghost ghost-update status
set -uo pipefail

DIR=${GHOST_DIR:-/opt/ghost/Ghost}
RUN_AS=${GHOST_USER:-ghost}
SERVICE=${GHOST_SERVICE:-ghost}
COPIES=${GHOST_COPIES:-/opt/ghost/update-copies}

say() { echo "$*"; }
fail() { echo "✗ $*" >&2; exit 1; }
as_her() { sudo -u "$RUN_AS" -H "$@"; }
repo() { as_her git -C "$DIR" "$@"; }

# The tag she's on, or the commit when it has none.
version() { repo describe --tags --exact-match 2>/dev/null || repo rev-parse --short HEAD; }

# The safety copies, newest first.
copies() { find "$COPIES" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -r; }

# Running, and still the same process 15 seconds later: a crash at startup gets restarted by
# systemd, so "active" alone doesn't mean she works.
stays_up() {
  local restarts pid
  sleep 5
  systemctl is-active --quiet "$SERVICE" || return 1
  restarts=$(systemctl show -p NRestarts --value "$SERVICE")
  pid=$(systemctl show -p MainPID --value "$SERVICE")
  sleep 10
  systemctl is-active --quiet "$SERVICE" &&
    [ "$(systemctl show -p NRestarts --value "$SERVICE")" = "$restarts" ] &&
    [ "$(systemctl show -p MainPID --value "$SERVICE")" = "$pid" ]
}

# Her settings and what she remembers, with the version they belong to. She's stopped by now, so
# the database is whole.
safety_copy() {
  local to file
  to="$COPIES/$(date +%Y%m%d-%H%M%S)"
  mkdir -p -m 700 "$COPIES" && mkdir -m 700 "$to" || return 1
  for file in "$DIR"/.env "$DIR"/data/ghost.db* "$DIR"/data/homelab-state.json; do
    [ ! -e "$file" ] || cp -a "$file" "$to/" || return 1
  done
  echo "$1" >"$to/version" || return 1
  say "✓ Safety copy: $to"
}

# Whether the installed libraries differ between two versions, apart from her own version number.
libraries_changed() {
  local lines
  lines=$(repo diff "$1" "$2" -- package-lock.json | grep '^[+-] ' | grep -v '"version":')
  [ -n "$lines" ]
}

install_libraries() {
  local omit=(--omit=dev)
  # The optional reranker stays if it's there.
  [ -d "$DIR/node_modules/@huggingface/transformers" ] || omit+=(--omit=optional)
  (cd "$DIR" && as_her npm ci "${omit[@]}" --no-fund --no-audit)
}

# Moves the clone to a commit, on a branch or on none, and installs libraries if they changed.
move_to() { # <commit> <main or empty> <the commit it's on>
  if [ -n "$2" ]; then
    repo checkout -q main && repo merge -q --ff-only "$1" || return 1
  else
    repo -c advice.detachedHead=false checkout -q "$1" || return 1
  fi
  ! libraries_changed "$3" "$1" || install_libraries
}

go_to() {
  local target=$1 branch='' name was was_commit was_branch commit
  exec 9>"/run/lock/$SERVICE-update.lock" && flock -n 9 || fail 'Another update is running.'
  [ -z "$(repo status --porcelain --untracked-files=no)" ] ||
    fail "Files in $DIR were changed by hand. Undo or commit that first: git status"

  if [ "$target" = main ]; then
    branch=main
    repo fetch -q origin main || fail "Can't reach GitHub. Nothing changed."
    commit=$(repo rev-parse FETCH_HEAD)
  elif [[ $target =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
    repo rev-parse -q --verify "refs/tags/$target" >/dev/null ||
      repo fetch -q origin tag "$target" || fail "No $target on GitHub, or no connection. Nothing changed."
    commit=$(repo rev-parse "refs/tags/$target^{commit}")
  else
    commit=$(repo rev-parse -q --verify "$target^{commit}") || fail "Not a version: $target"
  fi

  was=$(version)
  was_commit=$(repo rev-parse HEAD) || fail "Can't read $DIR."
  was_branch=$(repo branch --show-current)
  if [ "$commit" = "$was_commit" ]; then
    say "She's already on $was."
    return
  fi

  say "$was → $target"
  systemctl stop "$SERVICE" || fail "Couldn't stop $SERVICE. Nothing changed."
  if ! safety_copy "$was"; then
    systemctl start "$SERVICE"
    fail 'The safety copy failed, so nothing was updated. She was started again.'
  fi

  if move_to "$commit" "$branch" "$was_commit" && systemctl start "$SERVICE" && stays_up; then
    say "✓ She's up on $(version)"
    if ! repo diff --quiet "$was_commit" "$commit" -- src/commands src/deploy-commands.js; then
      say '• Command files changed. If the CHANGELOG says so, run:'
      say "  cd $DIR && sudo -u $RUN_AS -H npm run deploy"
    fi
    return
  fi

  say "✗ $target didn't work. Going back to $was."
  systemctl stop "$SERVICE"
  name=$was_commit
  [ -z "$was_branch" ] || name=$was_branch
  # A branch that was moved forward goes back too: it held nothing of its own.
  repo checkout -q "$name" && repo reset -q --keep "$was_commit" &&
    { ! libraries_changed "$commit" "$was_commit" || install_libraries; }
  systemctl start "$SERVICE"
  if stays_up; then
    fail "She's back on $(version). Look at her log: sudo journalctl -u $SERVICE -n 50"
  fi
  fail "She isn't staying up on $(version) either. Look at her log: sudo journalctl -u $SERVICE -n 50"
}

status() {
  local copy
  say "Version:     $(version) ($(repo log -1 --format='%h, %cd' --date=short))"
  say "Service:     $(systemctl is-active "$SERVICE"), since $(systemctl show -p ActiveEnterTimestamp --value "$SERVICE")"
  copy=$(copies | sed -n 1p)
  say "Safety copy: ${copy:-none yet}${copy:+ (from $(cat "$copy/version"))}"
}

back() {
  local copy now
  now=$(version)
  # An update that failed leaves a copy of the version she's still on: skip those.
  for copy in $(copies); do
    [ "$(cat "$copy/version")" != "$now" ] || continue
    go_to "$(cat "$copy/version")"
    say "Her settings and memory were left as they are. The older ones are in $copy"
    return
  done
  fail 'No earlier version to go back to.'
}

main() {
  [ "$(id -u)" = 0 ] || fail 'Run it with sudo.'
  [ -d "$DIR/.git" ] || fail "$DIR isn't a clone of Ghost."
  cd "$DIR" || exit 1
  case ${1:-} in
    status) status ;;
    back) back ;;
    main | v[0-9]*) go_to "$1" ;;
    *)
      sed -n '5,8s/^#   //p' "$0"
      [ $# = 0 ]
      ;;
  esac
}

main "$@"
exit
