#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ISO_PATH="${1:-${SCRIPT_DIR}/../dist/jarvis-os-amd64.iso}"

if [ ! -f "${ISO_PATH}" ]; then
  echo "ISO not found at ${ISO_PATH}. Run 'sudo bash boot/build-iso.sh' first."
  exit 1
fi

if ! command -v qemu-system-x86_64 >/dev/null 2>&1; then
  echo "Error: qemu-system-x86_64 is not installed."
  exit 1
fi

exec qemu-system-x86_64 \
  -m 4096 \
  -smp 4 \
  -cdrom "${ISO_PATH}" \
  -boot d \
  -net nic \
  -net user,hostfwd=tcp::4170-:4170
