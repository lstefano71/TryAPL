#!/usr/bin/env bash
# Builds local/dyalog.ext4 for the TryAPL browser demo. Run under WSL or Linux.
set -euo pipefail

cd -- "$(dirname -- "$0")"
mkdir -p local
assets=$PWD/local
version=0.2.0-261127-3b71fa5
dyalog=21.0.55109
debian_hash=18e863fd85a63b26f1b017ad76f560f169e8dde74619f0378f72bfaae22db30d
dyalog_hash=7ac252a4e7e72d48bfc286d585393429a3110f4dd4896a4654cccbe55a8a7513

work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT

download() {
    local name=$1 hash=$2 url=$3
    if [[ ! -f $assets/$name && -f ../spike/local/$name ]]; then
        cp -- "../spike/local/$name" "$work/$name"
        echo "$hash  $work/$name" | sha256sum --check
        mv -- "$work/$name" "$assets/$name"
    elif [[ ! -f $assets/$name ]]; then
        curl --fail --location --silent --show-error --retry 2 -o "$work/$name" "$url"
        echo "$hash  $work/$name" | sha256sum --check
        mv -- "$work/$name" "$assets/$name"
    else
        echo "$hash  $assets/$name" | sha256sum --check
    fi
}

download debian.erofs "$debian_hash" \
    "https://github.com/pithings/unkernel/releases/download/v$version/debian.erofs"
download dyalog.deb "$dyalog_hash" \
    "https://dyalog.com/uploads/php/download.dyalog.com/download.php?file=21.0/linux_64_${dyalog}_unicode.aarch64.deb"
[[ $(dpkg-deb -f "$assets/dyalog.deb" Architecture) == arm64 ]]
[[ $(dpkg-deb -f "$assets/dyalog.deb" Version) == "$dyalog" ]]

package_dir=./opt/mdyalog/21.0/64/unicode
mkdir -p "$work/pkg" "$work/root"
# The spike's minimum plus what the session needs for user commands (]display, ]box, ]help)
# and a few small library workspaces. GUI, .NET, RIDE app, help and samples stay out.
dpkg-deb --fsys-tarfile "$assets/dyalog.deb" |
    tar -xf - -C "$work/pkg" "$package_dir/dyalog" "$package_dir/LICENSE" \
        "$package_dir/aplkeys" "$package_dir/apltrans" "$package_dir/default.dse" \
        "$package_dir/lib/conga37_64.so" "$package_dir/lib/libconga37ssl64.so" \
        "$package_dir/StartupSession.aplf" "$package_dir/StartupSession" \
        "$package_dir/SALT" "$package_dir/Library" "$package_dir/aplunicd.ini" \
        "$package_dir/ws/dfns.dws" "$package_dir/ws/display.dws" "$package_dir/ws/util.dws" \
        "$package_dir/ws/salt.dws" "$package_dir/ws/min.dws" "$package_dir/ws/max.dws"
install -m 755 "$work/pkg/$package_dir/dyalog" "$work/root/dyalog"
cp -a -- "$work/pkg/$package_dir/." "$work/root/"
chmod -R u=rwX,go=rX "$work/root"
chmod 755 "$work/root/dyalog"

# Only the Unkernel guest mounts this image, read-only. WSL needs no loop device or sudo.
size_mib=$(( $(du -sm "$work/root" | cut -f1) * 5 / 4 + 8 ))
find "$work/root" -exec touch -d @1700000000 {} +
export E2FSPROGS_FAKE_TIME=1700000000
mke2fs -q -t ext4 -m 0 -b 4096 \
    -L dyalog-demo -U 2f7c0e8a-6b0f-4c55-9d1e-0c3d6f1b9a41 \
    -E root_owner=0:0,hash_seed=2f7c0e8a-6b0f-4c55-9d1e-0c3d6f1b9a41,lazy_itable_init=0,lazy_journal_init=0 \
    -d "$work/root" "$work/dyalog.ext4" "${size_mib}M"
while IFS= read -r path; do
    for field in uid gid; do printf 'set_inode_field "%s" %s 0\n' "$path" "$field"; done
    printf 'set_inode_field "%s" ctime @1700000000\n' "$path"
done < <(cd "$work/root"; find . -mindepth 1 -printf '/%P\n' | LC_ALL=C sort) > "$work/normalize"
if ! debugfs -w -f "$work/normalize" "$work/dyalog.ext4" > "$work/debugfs.log" 2>&1 ||
    grep -v -E '^(debugfs |debugfs: |$)' "$work/debugfs.log"; then
    cat "$work/debugfs.log" >&2
    exit 1
fi
mv -- "$work/dyalog.ext4" "$assets/dyalog.ext4"
sha256sum "$assets/dyalog.ext4"
