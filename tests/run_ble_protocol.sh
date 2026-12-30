#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
base=src/org/tacholab/app
javac -encoding UTF-8 -d "$tmp" "$base"/{CardDownload,Ddd,DddArchive,DownloadStatus,FlowControl,Kwp,OpQueue,PowerTrace,SessionGuard,TransportPolicy,WriteTracker}.java tests/{ProtocolTest,FlowControlTest,Round2Test,SpecTransportTest,DddArchiveTest}.java
for t in ProtocolTest FlowControlTest Round2Test SpecTransportTest DddArchiveTest; do
  java -cp "$tmp" "org.tacholab.app.$t" > "$tmp/$t.log" || { cat "$tmp/$t.log"; exit 1; }
  tail -n 1 "$tmp/$t.log"
done
