#!/usr/bin/env bash
# Builds the iOS app for a destination ('generic/platform=iOS Simulator' or 'generic/platform=iOS') in CI, from
# mobile/iosApp. The output goes to $XCODEBUILD_LOG; when the build fails, the compiler errors are printed on their own.
set -euo pipefail

destination=$1

# The staged shared.framework is arm64 only and the runner is arm64: without ARCHS the generic simulator destination
# also builds x86_64 and finds no slice for it. A failed target does not stop the others: Macs are scarce, so one run is to
# report the errors of the app and of both extensions.
status=0
xcodebuild build \
  -project Hauswart.xcodeproj \
  -scheme Hauswart \
  -destination "$destination" \
  -configuration Debug \
  -IDEBuildingContinueBuildingAfterErrors=YES \
  CODE_SIGNING_ALLOWED=NO \
  ARCHS=arm64 > "$XCODEBUILD_LOG" 2>&1 || status=$?

if [ "$status" -eq 0 ]; then
  tail -n 5 "$XCODEBUILD_LOG"
  exit 0
fi

echo "xcodebuild failed with exit code $status"
echo
echo "=== Compiler and build errors ==="
{ grep -E '(error|fatal error):' "$XCODEBUILD_LOG" || true; } | sed "s#$GITHUB_WORKSPACE/##" | awk '!seen[$0]++'
echo
echo "=== Last 150 lines of the xcodebuild log ==="
tail -n 150 "$XCODEBUILD_LOG"

{ grep -E ": error: " "$XCODEBUILD_LOG" || true; } | awk '!seen[$0]++' | head -n 10 \
  | sed -nE "s#^$GITHUB_WORKSPACE/([^:]+):([0-9]+):([0-9]+): error: (.*)#::error file=\1,line=\2,col=\3::\4#p" || true
exit "$status"
