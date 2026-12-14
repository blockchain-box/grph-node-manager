# Fixed remote script. Input is a reviewed package list or one public SSH key.
set -eu
umask 077
[ "$(id -u)" != 0 ] || exit 31
if [ "$1" = authorize ]; then
  IFS= read -r key
  case "$key" in
    'ssh-ed25519 '*|'ssh-rsa '*|'ecdsa-sha2-nistp384 '*|'ssh-mldsa44-ed25519@openssh.com '*|'ssh-mldsa44-ed25519 '*) ;;
    *) exit 32 ;;
  esac
  printf '%s\n' "$key" | ssh-keygen -lf - >/dev/null 2>&1 || exit 37
  cd "$HOME"
  [ ! -L .ssh ] && [ ! -L .ssh/authorized_keys ] || exit 32
  mkdir -p .ssh
  [ -f .ssh/authorized_keys ] || : >.ssh/authorized_keys
  if ! grep -Fq -- "${key#* }" .ssh/authorized_keys; then
    printf '\n%s\n' "$key" >>.ssh/authorized_keys
  fi
  exit 0
fi
[ "$(uname -s)" = Linux ] || exit 31
case "$(uname -m)" in
  x86_64) arch=x64; hash=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
  aarch64|arm64) arch=arm64; hash=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
  *) exit 31 ;;
esac
libc=$(getconf GNU_LIBC_VERSION 2>/dev/null) || exit 31
case "$libc" in 'glibc 2.'*) [ "${libc##*.}" -ge 38 ] || exit 31 ;; *) exit 31 ;; esac
runtime="$HOME/.grph-tools/node-24.24.0"
export PATH="$runtime/bin:$PATH"
missing=""
for bin in bash openssl jq tar curl gzip; do
  command -v "$bin" >/dev/null || missing="$missing $bin"
done
[ -s /etc/ssl/certs/ca-certificates.crt ] || [ -s /etc/pki/tls/certs/ca-bundle.crt ] || missing="$missing ca-certificates"
need_node=""
node -e 'process.exit(parseInt(process.versions.node)>=22?0:1)' >/dev/null 2>&1 || need_node=" Node.js-24.24.0"
plan="${missing}${need_node}"
if [ "$1" = inspect ]; then
  if [ -n "$plan" ]; then
    if [ -n "$missing" ]; then
      [ -x /usr/bin/apt-get ] && [ -x /usr/bin/sudo ] && grep -Eq '^ID=(ubuntu|debian)$' /etc/os-release || exit 33
    fi
    printf '%s\n' "${plan# }"
  fi
  exit 0
fi
[ "$1" = prepare ] || exit 34
IFS= read -r approved
[ "${plan# }" = "$approved" ] || exit 34
if [ -n "$missing" ]; then
  /usr/bin/sudo -n /usr/bin/apt-get update </dev/null >&2 || exit 35
  # Only package names from the fixed checks above can reach apt.
  /usr/bin/sudo -n /usr/bin/apt-get install -y --no-install-recommends --no-remove $missing </dev/null >&2 || exit 35
fi
if [ -n "$need_node" ]; then
  mkdir -p "$HOME/.grph-tools"
  [ ! -e "$runtime" ] || exit 36
  work=$(mktemp -d "$HOME/.grph-tools/install.XXXXXXXX")
  trap 'rm -rf "$work"' EXIT
  cd "$work"
  archive="node-v24.24.0-linux-$arch.tar.gz"
  curl -fsS --max-time 180 --retry 1 "https://nodejs.org/dist/v24.24.0/$archive" -o node.tgz || exit 36
  printf '%s  node.tgz\n' "$hash" | sha256sum -c - >&2 || exit 36
  mkdir -p node/bin
  tar -xzf node.tgz --strip-components=1 -C node "${archive%.tar.gz}/bin/node" || exit 36
  node/bin/node --version >&2 || exit 36
  mv -T node "$runtime"
fi
