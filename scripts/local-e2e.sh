#!/usr/bin/env bash
# Real local-service acceptance. Requires Bun, Rust and PostgreSQL tools.
set -euo pipefail
project_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_dir"
for tool in cargo initdb pg_ctl bun; do command -v "$tool" >/dev/null || { echo "Missing tool: $tool" >&2; exit 1; }; done
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/gike-local-e2e.XXXXXX")"
testnet_pid=""
cleanup() {
  if [ -n "$testnet_pid" ] && kill -0 "$testnet_pid" 2>/dev/null; then kill -INT "$testnet_pid"; wait "$testnet_pid" || true; fi
  if [ -f "$work_dir/postgres/postmaster.pid" ]; then pg_ctl -D "$work_dir/postgres" -m fast stop >/dev/null; fi
  # This directory was created above and contains only this run's test fixtures.
  rm -rf "$work_dir"
}
trap cleanup EXIT
cargo info pubky-testnet@0.20.0 >/dev/null
source_dir="$(find "$HOME/.cargo/registry/src" -maxdepth 2 -type d -name pubky-testnet-0.20.0 -print -quit)"
[ -n "$source_dir" ] || { echo 'Official pubky-testnet crate not found' >&2; exit 1; }
cp -R "$source_dir" "$work_dir/testnet"
# Limit homeserver/admin/approval listeners to loopback. The upstream routing
# relay's own defaults remain unchanged; it holds only temporary test routing.
bun -e 'const p=process.argv[1];const s=await Bun.file(p).text();await Bun.write(p,s.replaceAll("Ipv4Addr::new(0, 0, 0, 0)","Ipv4Addr::new(127, 0, 0, 1)"));' "$work_dir/testnet/src/static_testnet.rs"
cargo build --locked --manifest-path "$work_dir/testnet/Cargo.toml" --bin pubky-testnet --target-dir "$project_dir/.cache/testnet-target"
initdb -D "$work_dir/postgres" -A trust -U gike_test >"$work_dir/initdb.log"
pg_port="$(bun -e 'const listener=Bun.listen({hostname:"127.0.0.1",port:0,socket:{data(){}}});console.log(listener.port);listener.stop();')"
pg_ctl -D "$work_dir/postgres" -l "$work_dir/postgres.log" -o "-h 127.0.0.1 -p $pg_port -k $work_dir" start >/dev/null
TEST_PUBKY_CONNECTION_STRING="postgres://gike_test@127.0.0.1:$pg_port/postgres" "$project_dir/.cache/testnet-target/debug/pubky-testnet" >"$work_dir/testnet.log" 2>&1 &
testnet_pid=$!
# Readiness is tied to this process, not merely another service on its port.
ready=0
for attempt in $(seq 1 100); do
  if ! kill -0 "$testnet_pid" 2>/dev/null; then tail -30 "$work_dir/testnet.log"; exit 1; fi
  if grep -q 'Testnet running' "$work_dir/testnet.log"; then ready=1; break; fi
  sleep 0.1
done
[ "$ready" = 1 ] || { tail -30 "$work_dir/testnet.log"; exit 1; }
if [ "${GIKE_E2E_MODE:-all}" != "mcp" ]; then bun scripts/testnet-e2e.ts; fi
bun scripts/mcp-e2e.ts
