#!/usr/bin/env bash
# Checks one App Store provisioning profile before the release build, from mobile/iosApp:
#   check-profile.sh <bundle id> <entitlements file> <name of the variable with the profile, base64>
# The variable has the name of the repository secret it comes from. Needs $TEAM_ID and $RUNNER_TEMP. Every problem is printed.
set -euo pipefail

bundle_id=$1
entitlements=$2
secret=$3
profile_base64=${!secret:-}
failed=0

expected_name=$(/usr/libexec/PlistBuddy -c "Print :provisioningProfiles:$bundle_id" ExportOptions.plist)
advice="Create the App Store profile for $bundle_id named '$expected_name' in the Apple Developer portal, then store it: openssl base64 -A -in '${expected_name// /_}.mobileprovision' | gh secret set $secret"

if [ -z "$profile_base64" ]; then
  echo "::error::The secret $secret is not set. $advice"
  exit 1
fi

# <key> names out of an xml1 dump. plutil's json converter refuses values JSON cannot represent (data, date), and a
# profile's Entitlements dict can hold them.
keys_of() {
  { grep -o '<key>[^<]*</key>' || true; } | sed 's/<[^>]*>//g' | sort -u
}

profile="$RUNNER_TEMP/pf.mobileprovision"
plist="$RUNNER_TEMP/pf.plist"
echo "$profile_base64" | base64 -d > "$profile"
security cms -D -i "$profile" > "$plist"

expires=$(plutil -extract ExpirationDate raw -o - "$plist" 2>/dev/null || true)
if [ -n "$expires" ] && [ "$(date -u +%Y-%m-%d)" \> "${expires%%T*}" ]; then
  echo "::error::The provisioning profile for $bundle_id expired on $expires"
  failed=1
fi

actual_name=$(plutil -extract Name raw -o - "$plist")
if [ "$actual_name" != "$expected_name" ]; then
  echo "::error::The profile in $secret is named '$actual_name' but ExportOptions.plist expects '$expected_name'"
  failed=1
fi

app_id=$(plutil -extract Entitlements.application-identifier raw -o - "$plist" 2>/dev/null || true)
if [ "$app_id" != "$TEAM_ID.$bundle_id" ]; then
  echo "::error::The profile in $secret is for '$app_id', expected '$TEAM_ID.$bundle_id'"
  failed=1
fi

# Every entitlement that is requested must be granted by the profile; the profile carrying extras is fine.
requested=$(plutil -convert xml1 -o - "$entitlements" | keys_of)
granted=$(plutil -extract Entitlements xml1 -o - "$plist" | keys_of)
missing=$(comm -23 <(echo "$requested") <(echo "$granted"))
if [ -n "$missing" ]; then
  echo "::error::The profile for $bundle_id is missing entitlements: $(echo "$missing" | tr '\n' ' ')"
  failed=1
fi

# A profile made before the App ID got its group has the entitlement with an empty list.
if grep -q application-groups "$entitlements"; then
  groups=$(plutil -extract 'Entitlements.com\.apple\.security\.application-groups' xml1 -o - "$plist" 2>/dev/null || true)
  for group in $(sed -n 's/.*<string>\(group\.[^<]*\)<.*/\1/p' "$entitlements"); do
    if ! echo "$groups" | grep -q "<string>$group</string>"; then
      echo "::error::The profile for $bundle_id does not have the app group $group"
      failed=1
    fi
  done
fi

if [ "$failed" -ne 0 ]; then
  echo "::error::$advice"
  exit 1
fi
echo "ok: profile '$actual_name' (expires $expires)"
