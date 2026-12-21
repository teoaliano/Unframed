#!/bin/sh
set -eu

REPO="teoaliano/Unframed"
APP="$HOME/.local/share/unframed-app"
DATA="$HOME/.local/share/unframed"
BIN="$HOME/.local/bin"
UNIT_DIR="$HOME/.config/systemd/user"
say() { printf '%s\n' "$*"; }
fail() { say "$*" >&2; exit 1; }

UPDATE=0
REF=""
while [ $# -gt 0 ]; do
  case "$1" in
    --update) UPDATE=1 ;;
    --ref)
      shift
      REF="${1:-}"
      [ -n "$REF" ] || fail "--ref needs a branch, tag or commit."
      ;;
    *) fail "Unknown option: $1" ;;
  esac
  shift
done

case "$(uname -s)" in
  Linux) ;;
  *) fail "This installer is for Linux. On a Mac, use the Unframed app." ;;
esac

case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) fail "Unframed runs on x64 and arm64 Linux, not $(uname -m)." ;;
esac

command -v systemctl >/dev/null 2>&1 || fail "Unframed needs systemd to run as a service."
command -v curl >/dev/null 2>&1 || fail "Install curl first."
command -v tar >/dev/null 2>&1 || fail "Install tar first."

NODE="$(command -v node || true)"
[ -n "$NODE" ] || fail "Install Node 24 first: https://nodejs.org/en/download"
NODE_MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 24 ] || fail "Unframed needs Node 24 or newer, and this machine has Node $("$NODE" -v). Update Node: https://nodejs.org/en/download"
NPM="$(command -v npm || true)"
[ -n "$NPM" ] || fail "Install npm, which comes with Node."

install_bundle() {
  (cd "$1" && "$NPM" install --omit=dev --no-audit --no-fund --loglevel=error)
  rm -rf "$TARGET"
  mv "$1" "$TARGET"
  ln -sfn "versions/$VERSION" "$APP/current"
}

if [ -n "$REF" ]; then
  command -v git >/dev/null 2>&1 || fail "Install git first to build from a branch."
  SOURCE="$APP/source"
  if [ ! -d "$SOURCE/.git" ]; then
    rm -rf "$SOURCE"
    git clone --quiet --filter=blob:none --no-checkout "https://github.com/$REPO.git" "$SOURCE"
  fi
  git -C "$SOURCE" fetch --quiet --depth 1 origin "$REF" || fail "Could not find $REF in $REPO."
  git -C "$SOURCE" checkout --quiet --force --detach FETCH_HEAD
  VERSION="$(printf '%s' "$REF" | tr -c 'A-Za-z0-9._\n-' '-')-$(git -C "$SOURCE" rev-parse --short HEAD)"
  TARGET="$APP/versions/$VERSION"
  if [ -L "$APP/current" ] && [ "$(basename "$(readlink "$APP/current")")" = "$VERSION" ]; then
    say "Unframed $VERSION is already installed."
  else
    say "Building Unframed from $REF ($VERSION)…"
    [ -n "${TLDRAW_LICENSE_KEY:-}" ] || say "TLDRAW_LICENSE_KEY is not set, so the iPad canvas shows tldraw's license notice."
    rm -rf "$TARGET.partial"
    (cd "$SOURCE" && "$NODE" "$(dirname "$NPM")/npx" --yes pnpm@9.15.4 install --frozen-lockfile --silent) || fail "Could not install the build tools for $REF."
    (cd "$SOURCE" && "$NODE" scripts/build.ts --out "$TARGET.partial") || fail "Could not build $REF."
    install_bundle "$TARGET.partial"
  fi
else
  TAG="$(curl -fsSL "https://api.github.com/repos/$REPO/tags?per_page=100" | grep -o '"name": *"engine-v[0-9]*\.[0-9]*\.[0-9]*-dist"' | sed 's/.*"\(engine-v[^"]*\)"/\1/' | sort -t. -k1,1V -k2,2n -k3,3n | tail -n 1)"
  [ -n "$TAG" ] || fail "Could not find an Unframed engine build to download. Try again later, or build from a branch with --ref <branch>."
  VERSION="$(printf '%s' "$TAG" | sed 's/^engine-v//; s/-dist$//')"
  TARGET="$APP/versions/$VERSION"
  if [ -L "$APP/current" ] && [ "$(basename "$(readlink "$APP/current")")" = "$VERSION" ]; then
    say "Unframed $VERSION is already installed."
  else
    say "Downloading Unframed $VERSION…"
    rm -rf "$TARGET.partial"
    mkdir -p "$TARGET.partial"
    curl -fsSL "https://github.com/$REPO/archive/refs/tags/$TAG.tar.gz" | tar -xz -C "$TARGET.partial" --strip-components=1
    install_bundle "$TARGET.partial"
  fi
fi

mkdir -p "$BIN"
cat > "$BIN/unframed" <<SCRIPT
#!/bin/sh
UNFRAMED_DATA_DIR="$DATA" exec "$NODE" "$APP/current/server/cli.js" "\$@"
SCRIPT
chmod +x "$BIN/unframed"

if [ "$UPDATE" -eq 0 ]; then
  mkdir -p "$DATA" "$HOME/Pictures/Unframed"
  if [ ! -f "$DATA/.env" ]; then
    printf 'OUTPUT_DIR=%s\nNATIVE_ACCESS=on\n' "$HOME/Pictures/Unframed" > "$DATA/.env"
    chmod 600 "$DATA/.env"
  fi
fi

CHROME=""
for name in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge brave-browser; do
  if command -v "$name" >/dev/null 2>&1; then CHROME="$(command -v "$name")"; break; fi
done
SHELL_CACHE="$HOME/.cache/ms-playwright"
find_shell() {
  find "$SHELL_CACHE" -type f \( -name chrome-headless-shell -o -name headless_shell \) -perm -u+x 2>/dev/null | sort | tail -n 1
}
CHROME_PATH=""
if [ -z "$CHROME" ] && [ ! -d "$HOME/.cache/puppeteer/chrome-headless-shell" ]; then
  if [ "$ARCH" = x64 ]; then
    say "No Chrome found. Downloading Chrome's headless build for previews and renders…"
    "$NODE" "$(dirname "$NPM")/npx" --yes @puppeteer/browsers install chrome-headless-shell@stable --path "$HOME/.cache/puppeteer" >/dev/null || say "Could not download Chrome. Install Chromium for previews and renders."
  else
    CHROME_PATH="$(find_shell)"
    if [ -z "$CHROME_PATH" ]; then
      say "No Chrome found. Downloading Chromium's headless build for previews and renders…"
      PLAYWRIGHT_BROWSERS_PATH="$SHELL_CACHE" "$NODE" "$(dirname "$NPM")/npx" --yes playwright@1.63.0 install chromium-headless-shell >/dev/null 2>&1 || true
      CHROME_PATH="$(find_shell)"
    fi
    [ -n "$CHROME_PATH" ] || say "Could not download Chromium. Install it (for example: sudo apt install chromium) for previews and renders."
  fi
fi
CHROME_LINE=""
[ -n "$CHROME_PATH" ] && CHROME_LINE="Environment=UNFRAMED_CHROME_PATH=$CHROME_PATH"

mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/unframed.service" <<UNIT
[Unit]
Description=Unframed engine
After=network-online.target

[Service]
Environment=UNFRAMED_DATA_DIR=$DATA
Environment=UNFRAMED_CLIENT_DIST=$APP/current/client/dist
Environment=UNFRAMED_FEATURES=native-app
Environment=UNFRAMED_NO_DESKTOP=1
$CHROME_LINE
ExecStart=$NODE $APP/current/server/index.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable unframed.service >/dev/null
systemctl --user restart unframed.service
loginctl enable-linger "$USER" 2>/dev/null || say "To keep Unframed running after you log out, run: sudo loginctl enable-linger $USER"

say ""
say "Unframed $VERSION is installed and running."
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) say "Add $BIN to your PATH to use the unframed command." ;;
esac
if [ "$UPDATE" -eq 0 ]; then
  say "Next: run 'unframed setup', then 'unframed pair' to pair your iPhone or iPad."
fi
