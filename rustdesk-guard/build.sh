#!/usr/bin/env bash
# Builds both Windows programs into dist/. Works on Linux, macOS and Git Bash.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p dist
for app in employee manager; do
  go run github.com/tc-hib/go-winres@v0.3.3 make --arch amd64 --in winres/winres.json --out "cmd/$app/rsrc"
done
export GOOS=windows GOARCH=amd64 CGO_ENABLED=0
go build -trimpath -ldflags "-s -w -H windowsgui" -o dist/RustDeskGuard-Employee.exe ./cmd/employee
go build -trimpath -ldflags "-s -w -H windowsgui" -o dist/RustDeskGuard-Manager.exe ./cmd/manager
