#!/usr/bin/env bash
set -euo pipefail

# Jarvis OS — Reproducible Bootable ISO Builder (Debian Bookworm x86_64 UEFI + BIOS)
# Usage: sudo bash boot/build-iso.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
BUILD_DIR="${PROJECT_ROOT}/dist/iso-build"
ISO_OUT="${PROJECT_ROOT}/dist/jarvis-os-amd64.iso"

if ! command -v lb >/dev/null 2>&1; then
  echo "Error: live-build ('lb') is required. Install on Debian/Ubuntu/WSL2:"
  echo "  sudo apt-get update && sudo apt-get install -y live-build xorriso squashfs-tools grub-pc-bin grub-efi-amd64-bin"
  exit 1
fi

mkdir -p "${BUILD_DIR}" "${PROJECT_ROOT}/dist"
cd "${BUILD_DIR}"

lb clean --purge || true
lb config \
  --distribution bookworm \
  --architecture amd64 \
  --binary-images iso-hybrid \
  --bootappend-live "boot=live components quiet splash" \
  --archive-areas "main contrib non-free non-free-firmware" \
  --debian-installer live

mkdir -p config/package-lists config/includes.chroot/opt/jarvis-os config/includes.chroot/etc/systemd/system config/includes.chroot/usr/local/bin

cat > config/package-lists/jarvis-os.list.chroot <<'EOF'
linux-image-amd64
systemd-sysv
network-manager
labwc
foot
chromium
python3
python3-pip
curl
ca-certificates
wine
qemu-system-arm
qemu-user-static
git
sudo
EOF

# Copy Jarvis OS application into /opt/jarvis-os
rsync -a --exclude 'node_modules' --exclude 'dist' --exclude 'data' "${PROJECT_ROOT}/" config/includes.chroot/opt/jarvis-os/

# Install systemd unit and Wayland kiosk launcher
cp "${SCRIPT_DIR}/systemd/jarvis-os.service" config/includes.chroot/etc/systemd/system/jarvis-os.service
cp "${SCRIPT_DIR}/kiosk-wayland.sh" config/includes.chroot/usr/local/bin/jarvis-kiosk-wayland
chmod +x config/includes.chroot/usr/local/bin/jarvis-kiosk-wayland

mkdir -p config/hooks/live
cat > config/hooks/live/0100-enable-jarvis.hook.chroot <<'EOF'
#!/bin/sh
set -e
# Install Node.js 24 LTS & enable Jarvis OS service
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs
systemctl enable jarvis-os.service
EOF
chmod +x config/hooks/live/0100-enable-jarvis.hook.chroot

lb build
cp live-image-amd64.hybrid.iso "${ISO_OUT}"
echo "Bootable Jarvis OS ISO created at: ${ISO_OUT}"
