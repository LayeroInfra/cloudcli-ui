# Shared by workspace-run-deploy and workspace-run-stage (roadmap A7): make
# sure the workspace VM has production node_modules for a checkout's
# package-lock.json, building them here in Docker when it has none.
#
#   vm_deps_ensure <checkout dir>
#
# WORKSPACE_DEPS_REBUILD=1 builds a set even when the VM can already serve the
# lock — to try the Docker path, to move a lock onto a reproducible set (which
# the VM then prefers), or to replace a stored set (unpacked against itself, so
# only what differs takes new space).
#
# The set is built as linux/amd64 (the VM is x86_64) from ci/deps/Dockerfile —
# Debian bookworm with exactly the VM's Node (infra/versions.env, checked by
# SHA-256) — with `npm ci --omit=dev` on a copy of package.json without the
# root package's own scripts (they need repo files and dev tools; npm rebuild
# would still run them — stage run #71). The dependencies' install scripts,
# which build the native modules, run as usual. The natives are loaded once in
# the container and once more on the VM (workspace-deps install) before the
# set counts. Needs Docker on this Mac (Docker Desktop, OrbStack or colima).
# shellcheck shell=bash

VM_DEPS_SSH_CONFIG="${HOME}/.config/layero-workspace/ssh/config"
VM_DEPS_SSH_HOST="${WORKSPACE_DEPLOY_SSH_HOST:-layero-workspace}"
VM_DEPS_CACHE="${WORKSPACE_DEPS_BUILD_DIR:-$HOME/.cache/layero-workspace/deps}"

vm_deps_ssh() { ssh -F "$VM_DEPS_SSH_CONFIG" -o BatchMode=yes "$VM_DEPS_SSH_HOST" "$@"; }

vm_deps_ensure() {
  local checkout="$1" hash work image node_version node_sha tarball check
  hash="$(shasum -a 256 "$checkout/package-lock.json" | cut -d' ' -f1)"
  local replace=""
  if [ "${WORKSPACE_DEPS_REBUILD:-0}" = 1 ]; then
    replace="--replace"
  elif vm_deps_ssh "\$HOME/.local/bin/workspace-deps has $hash"; then
    echo "deps: the VM has node_modules for lock ${hash:0:16}"
    return 0
  fi
  echo "==> deps: building node_modules for lock ${hash:0:16} (linux/amd64, Docker)"
  if ! docker info >/dev/null 2>&1; then
    echo "deps: Docker is not running on this Mac — it builds the VM's node_modules for a new package-lock.json" >&2
    echo "      (start Docker Desktop, OrbStack or colima, then rerun)" >&2
    return 1
  fi
  # shellcheck source=/dev/null
  node_version="$(sed -nE 's/^NODE_VERSION=//p' "$checkout/infra/versions.env")"
  node_sha="$(sed -nE 's/^NODE_LINUX_X64_SHA256=//p' "$checkout/infra/versions.env")"
  [ -n "$node_version" ] && [ -n "$node_sha" ] || { echo "deps: no NODE_VERSION / NODE_LINUX_X64_SHA256 in infra/versions.env" >&2; return 1; }
  image="layero-workspace-deps:node-$node_version"
  docker build -q --platform linux/amd64 -t "$image" \
    --build-arg "NODE_VERSION=$node_version" --build-arg "NODE_SHA256=$node_sha" \
    "$checkout/ci/deps" >/dev/null

  work="$VM_DEPS_CACHE/${hash:0:16}"
  rm -rf "$work"
  mkdir -p "$work"
  cp "$checkout/package.json" "$checkout/package-lock.json" "$work/"
  check='const D=require("better-sqlite3");new D(":memory:").prepare("select 1").get();require("bcrypt").hashSync("x",4);require("node-pty");'
  # As this user, so the files stay removable here (colima would leave root's).
  docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$work:/work" -w /work "$image" bash -ec "
    # The root package's own scripts (postinstall: scripts/fix-node-pty.js,
    # a macOS fix; prepare: husky, a dev tool) need files that are not here;
    # the copy drops them. The lockfile does not record them, so it stays the
    # same lock. The dependencies' install scripts (native builds) still run.
    npm pkg delete scripts
    npm ci --omit=dev --no-audit --no-fund --foreground-scripts
    node -e '$check'
    echo 'deps: natives load in the container'"

  tarball="$VM_DEPS_CACHE/deps-${hash:0:16}.tgz"
  # esbuild can install two names for one inode. Send regular file data
  # for each name; the receiving VM deduplicates only verified files.
  docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
    -v "$work:/work:ro" "$image" \
    tar --hard-dereference -czf - -C /work node_modules package-lock.json > "$tarball"
  echo "deps: $(du -h "$tarball" | cut -f1) → VM"
  # Room for the archive plus a 1 GiB margin, after pruning unused sets. The VM
  # unpacks file by file and links whatever is unchanged, so a new set costs
  # only what changed; it stops on its own before the disk gets low.
  if ! vm_deps_ssh "\$HOME/.local/bin/workspace-deps space $(wc -c < "$tarball" | tr -d ' ')"; then
    rm -rf "$work" "$tarball"
    return 1
  fi
  rsync -a -e "ssh -F $VM_DEPS_SSH_CONFIG -o BatchMode=yes" "$tarball" \
    "$VM_DEPS_SSH_HOST:.local/share/cloudcli-deps/.upload-${hash:0:16}.tgz"
  vm_deps_ssh "\$HOME/.local/bin/workspace-deps install $hash \$HOME/.local/share/cloudcli-deps/.upload-${hash:0:16}.tgz $replace"
  rm -rf "$work" "$tarball"
}
