# The caller supplies a fresh UUID, the archive digest and a validated public key.
set -eu
umask 077
[ "$(id -u)" != 0 ] || exit 41
case "$HOME" in /*) ;; *) exit 41 ;; esac
case "$HOME" in *[!a-zA-Z0-9_./-]*) exit 41 ;; esac
base="$HOME/.grph-tools"
[ ! -L "$base" ] || exit 41
mkdir -p "$base"
dir="$base/ssh-$1"
mkdir "$dir"
cd "$dir"
trap 'rm -rf "$dir"' EXIT
cat >bundle
printf '%s  bundle\n' "$2" | sha256sum -c - >&2
tar -xzf bundle
rm bundle
./ssh-keygen -q -t ed25519 -N '' -f host
printf '%s\n' "$3" >authorized_keys
./ssh-keygen -lf authorized_keys >&2
cat >config <<CONF
HostKey $dir/host
SshdSessionPath $dir/sshd-session
SshdAuthPath $dir/sshd-auth
AuthorizedKeysFile $dir/authorized_keys
PubkeyAuthentication yes
PubkeyAcceptedAlgorithms ssh-mldsa44-ed25519
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers $(id -un)
AllowAgentForwarding no
PermitTTY no
X11Forwarding no
PermitUserRC no
SetEnv PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
LogLevel ERROR
CONF
"$dir/sshd" -t -f "$dir/config"
cut -d' ' -f1,2 host.pub
trap - EXIT
