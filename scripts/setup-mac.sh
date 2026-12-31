#!/bin/bash
# Sets the office up on a Mac: checks, installs, signs in, and puts a
# "Start Office" icon on the Desktop. Safe to run again.
#   bash setup-mac.sh [path to your project]
set -eu
stop() { printf '\n%s\n\n' "$1" >&2; exit 1; }
[ "$(uname)" = Darwin ] || [ -n "${OFFICE_SETUP_TEST:-}" ] || stop 'This script is for Mac. See README.md for other computers.'

from="$(cd "$(dirname "$0")/.." && pwd)"
app="$HOME/agent-office"
project="${1:-$HOME/office-practice}"

echo '1 of 5  Checking Node and git'
if ! command -v node >/dev/null; then
  command -v brew >/dev/null || stop 'Node.js is missing. Install the LTS version from https://nodejs.org, open a new Terminal window, and run this again.'
  brew install node
fi
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit((a === 20 && b >= 19) || (a === 22 && b >= 12) || a > 22 ? 0 : 1)' \
  || stop "Node.js $(node -v) is too old. Install the LTS version from https://nodejs.org, open a new Terminal window, and run this again."
if [ "$(uname)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then
  xcode-select --install || true
  stop "Your Mac is now offering to install Apple's command line tools, which include git. Accept, wait for it to finish, and run this again."
fi
git --version >/dev/null || stop 'git is missing.'

echo "2 of 5  Installing the office in $app"
if [ "$from" != "$app" ]; then mkdir -p "$app"; cp -R "$from/." "$app/"; fi
cd "$app"
npm install --no-audit --no-fund --loglevel=error

echo '3 of 5  Checking your Claude sign-in'
claude="$(node -p '`node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`')"
[ -x "$claude" ] || stop "The agents' own copy of Claude didn't install. Run this again, and send me what it prints if it still fails."
if ! "$claude" auth status 2>/dev/null | grep -q '"loggedIn": *true'; then
  echo '        Your browser will open. Sign in with your Claude account.'
  "$claude" auth login
fi

echo "4 of 5  Preparing the project: $project"
if [ $# -eq 0 ] && [ ! -e "$project" ]; then
  mkdir -p "$project"
  printf '# Practice project\n\nA safe place to try the office.\n' > "$project/README.md"
  git -C "$project" init -q
  git -C "$project" add README.md
  git -C "$project" -c user.name='Agent Office' -c user.email=agent-office@localhost -c commit.gpgsign=false commit -qm 'Start'
fi
project="$(cd "$project" && pwd)" || stop "$project doesn't exist."
git -C "$project" rev-parse --verify -q HEAD >/dev/null || stop "$project isn't a git project with a first commit yet."

echo '5 of 5  Putting "Start Office" on your Desktop'
icon="$HOME/Desktop/Start Office.command"
mkdir -p "$HOME/Desktop"
{
  echo '#!/bin/bash'
  echo '# Made by agent-office/scripts/setup-mac.sh. Close the office with Ctrl+C.'
  printf 'export PATH=%q:"$PATH"\n' "$(dirname "$(command -v node)")"
  printf 'cd %q && exec npm start -- --open --project %q\n' "$app" "$project"
} > "$icon"
chmod +x "$icon"

printf '\nDone. Double-click "Start Office" on your Desktop whenever you want to open it.\n\n'
[ "$(uname)" != Darwin ] || open "$icon"
