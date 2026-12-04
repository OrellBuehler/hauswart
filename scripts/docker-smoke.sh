#!/usr/bin/env bash
# End-to-end smoke test of a running hauswart container through its public HTTP surface.
# Usage: scripts/docker-smoke.sh <base-url> [expected-version]
# The server must run with ORIGIN=<base-url> and without HAUSWART_SETUP_TOKEN, on an empty /data.
set -euo pipefail

base="${1:?usage: docker-smoke.sh <base-url> [expected-version]}"
expected="${2:-}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
jar="$work/cookies"

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

session() {
  curl --fail-with-body -sS -b "$jar" -c "$jar" -H "Origin: $base" -H 'Content-Type: application/json' "$@"
}

step "health"
curl --fail-with-body -sS "$base/api/health" | jq -e '.status == "ok"' >/dev/null
version="$(curl --fail-with-body -sS "$base/api/v1/health" | jq -r '.version')"
echo "version: $version"
if [ -n "$expected" ] && [ "$version" != "$expected" ]; then
  fail "expected version $expected, got $version"
fi

step "setup"
curl --fail-with-body -sS "$base/api/v1/setup" | jq -e '.needsSetup == true' >/dev/null
session -X POST "$base/api/v1/setup" \
  -d '{"username":"smoke","displayName":"Smoke Test","password":"smoke-test-password","locale":"en"}' |
  jq -e '.user.username == "smoke"' >/dev/null

step "api token"
token="$(session -X POST "$base/api/v1/tokens" \
  -d '{"name":"smoke","kind":"integration","scopes":["read","write","docs:write"]}' | jq -r '.token')"
case "$token" in hw_*) ;; *) fail "unexpected token" ;; esac
api() { curl --fail-with-body -sS -H "Authorization: Bearer $token" "$@"; }

step "documentation page (markdown worker)"
api -X POST "$base/api/v1/pages" -H 'Content-Type: application/json' \
  -d '{"title":"Smoke","bodyMd":"# Heading\n\nSome **bold** text and a [[other-page]] link.\n"}' |
  tee "$work/page.json" | jq -e '.renderedHtml | contains("<strong>bold</strong>")' >/dev/null

step "defect, PNG upload (image pipeline) and PDF export"
defect="$(api -X POST "$base/api/v1/defects" -H 'Content-Type: application/json' \
  -d '{"title":"Smoke defect","severity":"low"}' | jq -r '.id')"
printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' |
  base64 -d >"$work/pixel.png"
# A bearer upload carries no Origin header: only cookie requests are checked against forgery.
api -X POST "$base/api/v1/attachments" \
  -F "file=@$work/pixel.png;type=image/png" -F ownerType=defect -F "ownerId=$defect" |
  jq -e '.mime == "image/png" and .thumbUrl != null' >/dev/null
api "$base/api/v1/defects/export.pdf" -o "$work/defects.pdf"
[ "$(head -c 4 "$work/defects.pdf")" = "%PDF" ] || fail "defect export is not a PDF"

step "PDF preview (the PDF process)"
# An assistant reads attachments through GET /attachments/{id}/preview, and a PDF is only ever opened in a process of its own
# with a time and memory limit: Bun starts build/server/pdf.child.js under a shell that sets the kernel's limits. A missing
# bundle, or an image whose /bin/sh cannot set those limits, would turn every read into an unreadable PDF, so these reads
# passing shows that the child and its limits work inside the image. The last one is a PDF of 607 bytes whose page tree lists
# the same child 5 ** 11 times (a reader that walks it needs seconds and over a gigabyte): it must be refused at once.
pdf_header() { tr -d '\r' <"$1" | { grep -i "^$2:" || true; } | head -n 1 | cut -d: -f2- | sed 's/^ *//'; }
pdf_defect="$(api -X POST "$base/api/v1/defects" -H 'Content-Type: application/json' \
  -d '{"title":"Smoke PDF defect","severity":"low"}' | jq -r '.id')"
upload_pdf() {
  api -X POST "$base/api/v1/attachments" -F "file=@$1;type=application/pdf" -F ownerType=defect -F "ownerId=$pdf_defect" | jq -r '.id'
}
pdf_id="$(upload_pdf "$work/defects.pdf")"
curl --fail-with-body -sS --max-time 30 -D "$work/preview.headers" -o "$work/preview.pdf" \
  -H "Authorization: Bearer $token" "$base/api/v1/attachments/$pdf_id/preview"
[ "$(head -c 4 "$work/preview.pdf")" = "%PDF" ] || fail "PDF preview is not a PDF"
pages="$(pdf_header "$work/preview.headers" x-page-count)"
case "$pages" in '' | *[!0-9]*) fail "PDF preview has no page count ('$pages')" ;; esac
[ "$pages" -ge 1 ] || fail "PDF preview counts $pages pages"
curl --fail-with-body -sS --max-time 30 -D "$work/pages.headers" -o "$work/pages.pdf" \
  -H "Authorization: Bearer $token" "$base/api/v1/attachments/$pdf_id/preview?pages=1"
[ "$(head -c 4 "$work/pages.pdf")" = "%PDF" ] || fail "the first page is not a PDF"
[ "$(pdf_header "$work/pages.headers" x-page-count)" = "$pages" ] || fail "page count differs between whole file and page range"
printf '%s' 'JVBERi0xLjcKJYGBgYEKCjE1IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9UeXBlIC9PYmpTdG0KL04gMTQKL0ZpcnN0IDg1Ci9MZW5ndGggMjgyCj4+CnN0cmVhbQp4nIVTy2oEIRC8+xX1B9q+hWUP2WMIhCW3sIchOywLIRP2AcnfRx2ihKAerGboqprqRgkCEtpAwQVokNEwkFLCQgaCg7IED60IAUZIkIBxkUiw2oIknIxfCl4okIb3EpsN4y/fnzP483Sar4w/no9XvKa2wB4HxnfL/eMGYtstq+TddJvelxNbVaBE/stIjdS+zEmd+3w/X5f75S0KIi+y+dN8PE8Py1f8oUjTCQEVz+G/VU2mcrAWlsCm57EO18LiIbsmJpNbWDfXd7GZ3cLiYvsuLrNbWFzUIIzP9BbWkcwgTsj8FhYf5wd5SGRBr9TZghikIlqFnVJHDGa0rPiesrJTil1wdrQzWi9wrxQ7HZ/u7+5+AO6Q8mUKZW5kc3RyZWFtCmVuZG9iagoKMTYgMCBvYmoKPDwKL1NpemUgMTcKL1Jvb3QgMiAwIFIKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL1R5cGUgL1hSZWYKL0xlbmd0aCA1MQovVyBbIDEgMiAyIF0KL0luZGV4IFsgMCAxNyBdCj4+CnN0cmVhbQp4nBXESRKAIBAAsR5cEJDSt/PhoTqHAJmFDyys2GGnXXZbtceadRv22gx+iFiwAdqFA+0KZW5kc3RyZWFtCmVuZG9iagoKc3RhcnR4cmVmCjQwMgolJUVPRg==' | base64 -d >"$work/trap.pdf"
trap_id="$(upload_pdf "$work/trap.pdf")"
trap_status="$(curl -sS --max-time 30 -o "$work/trap.json" -w '%{http_code}' \
  -H "Authorization: Bearer $token" "$base/api/v1/attachments/$trap_id/preview?pages=1")"
[ "$trap_status" = "400" ] || fail "the page tree trap answered HTTP $trap_status, not 400"
jq -e '.error.details.code == "unreadable"' "$work/trap.json" >/dev/null || fail "the page tree trap is not refused as unreadable"
curl --fail-with-body -sS --max-time 30 -o /dev/null \
  -H "Authorization: Bearer $token" "$base/api/v1/attachments/$pdf_id/preview?pages=1" ||
  fail "a PDF cannot be read after a refused one"

step "vehicle 3D model (a self-contained .glb) is stored, served as bytes and refused when it is not one"
# A binary glTF of one named node, built in the shell: 12 byte header, one JSON chunk (padded with spaces to a multiple of 4),
# every number little-endian.
le32() { printf "$(printf '\\x%02x\\x%02x\\x%02x\\x%02x' $(($1 & 255)) $((($1 >> 8) & 255)) $((($1 >> 16) & 255)) $((($1 >> 24) & 255)))"; }
model_json='{"asset":{"version":"2.0"},"nodes":[{"name":"Body"}]}'
while [ $((${#model_json} % 4)) -ne 0 ]; do model_json="$model_json "; done
{
  printf 'glTF'
  le32 2
  le32 $((12 + 8 + ${#model_json}))
  le32 ${#model_json}
  printf 'JSON'
  printf '%s' "$model_json"
} >"$work/model.glb"
car="$(api -X POST "$base/api/v1/assets" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke car","kind":"vehicle"}' | jq -r '.id')"
api -X PUT "$base/api/v1/assets/$car/vehicle/model" -F "file=@$work/model.glb;type=model/gltf-binary" |
  jq -e '.filename == "model.glb" and .nodes == ["Body"] and .parts.wheels == []' >/dev/null
api "$base/api/v1/assets/$car/vehicle/model/file" -D "$work/model.headers" -o "$work/model.out"
cmp "$work/model.glb" "$work/model.out" || fail "the model file did not come back as it went in"
grep -qi '^content-type: model/gltf-binary' "$work/model.headers" || fail "the model file has the wrong content type"
# A model is no attachment, and a file that is no model is refused with the reason.
[ "$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$base/api/v1/attachments" -H "Authorization: Bearer $token" \
  -F "file=@$work/model.glb;type=model/gltf-binary" -F ownerType=defect -F "ownerId=$defect")" = 415 ] ||
  fail "a model was taken for an attachment"
[ "$(curl -sS -o "$work/refused.json" -w '%{http_code}' -X PUT "$base/api/v1/assets/$car/vehicle/model" \
  -H "Authorization: Bearer $token" -F "file=@$work/pixel.png;type=image/png")" = 400 ] ||
  fail "a PNG was taken for a model"
jq -e '.error.details.code == "not_glb" and .error.details.field == "file"' "$work/refused.json" >/dev/null ||
  fail "the refusal of a PNG carries no reason"
api -X DELETE "$base/api/v1/assets/$car/vehicle/model" >/dev/null

step "emergency sheet (PDF) and guest link"
api "$base/api/v1/emergency/export.pdf" -o "$work/emergency.pdf"
[ "$(head -c 4 "$work/emergency.pdf")" = "%PDF" ] || fail "emergency sheet is not a PDF"
expires="$(date -u -d '+7 days' +%Y-%m-%dT%H:%M:%SZ)"
guest="$(session -X POST "$base/api/v1/guest-links" \
  -d "{\"label\":\"smoke\",\"expiresAt\":\"$expires\"}" | jq -r '.url')"
curl --fail-with-body -sS "$guest" | grep -qi '<html' || fail "guest page did not render"

step "cross-site writes are refused"
evil="https://evil.example"
expect_status() {
  local want="$1" got
  shift
  got="$(curl -sS -o /dev/null -w '%{http_code}' "$@")"
  [ "$got" = "$want" ] || fail "expected HTTP $want, got $got for: $*"
}
# the PIN form of a guest page is a SvelteKit form action, outside the API
expect_status 403 -X POST "$guest" -H "Origin: $evil" --data-urlencode pin=1234
expect_status 403 -X POST "$guest" --data-urlencode pin=1234
expect_status 303 -X POST "$guest" -H "Origin: $base" -H "Accept: text/html" --data-urlencode pin=1234
# a browser posts that form from the guest page with "Origin: null" (that page sends no referrer)
expect_status 303 -X POST "$guest" -H "Origin: null" -H "Sec-Fetch-Site: same-origin" \
  -H "Accept: text/html" --data-urlencode pin=1234
expect_status 403 -X POST "$guest" -H "Origin: null" -H "Sec-Fetch-Site: cross-site" --data-urlencode pin=1234
# cookie requests in the encodings a cross-site HTML form can send
expect_status 403 -X POST "$base/api/v1/attachments" -b "$jar" -H "Origin: $evil" \
  -F "file=@$work/pixel.png;type=image/png" -F ownerType=defect -F "ownerId=$defect"
expect_status 403 -X POST "$base/api/v1/attachments" -b "$jar" \
  -F "file=@$work/pixel.png;type=image/png" -F ownerType=defect -F "ownerId=$defect"
expect_status 403 -X POST "$base/api/v1/tokens" -b "$jar" -H "Origin: $evil" --data-urlencode name=forged
api "$base/api/v1/attachments?ownerType=defect&ownerId=$defect" | jq -e '.items | length == 1' >/dev/null

step "cost import: CSV and xlsx dry runs (the spreadsheet parser process)"
# A broken path to the bundled parser (build/server/cost-import.parser.js) would turn every import into 503 busy, and so
# would an image whose /bin/sh cannot set the parser's kernel limits (`ulimit -d` and `-t`; busybox ash can): the runner
# refuses to start a parser without them and logs costs.import_parser_limits_failed. So these dry runs passing means the
# limits are in place inside the image.
import_token="$(session -X POST "$base/api/v1/tokens" \
  -d '{"name":"smoke import","kind":"integration","scopes":["read","costs:write"]}' | jq -r '.token')"
import_file() {
  curl --fail-with-body -sS -H "Authorization: Bearer $import_token" "$base/api/v1/costs/import" \
    -F "file=@$1" --form-string 'options={"dryRun":true}'
}
printf 'Datum;Titel;Betrag\r\n2026-01-02;Brot;4.50\r\n' >"$work/costs.csv"
import_file "$work/costs.csv" |
  jq -e '.dryRun and .file.format == "csv" and .counts.entries == 1 and .rows[0].entries[0].amountMinor == 450' >/dev/null
# a synthetic two-row workbook (built in code, no real data)
tr -d '\n' <<'XLSX' | base64 -d >"$work/costs.xlsx"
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
XLSX
import_file "$work/costs.xlsx" |
  jq -e '.file.format == "xlsx" and .sheet == "Kosten" and .counts.entries == 1 and .rows[0].entries[0].amountMinor == 450' >/dev/null
# a synthetic legacy workbook (gzip, base64): checked, its one Workbook stream moved into a compound file of its own, read
tr -d '\n' <<'XLS' | base64 -d | gunzip >"$work/costs.xls"
H4sIAAAAAAACA+1Xz08TQRT+ZrtbtuVHt60okkjMXjQaI7QBuYC14UAwGkJNTMREICo1ohioB2/+vGn0D/Di0ZN60cSYWP8Ao+HoCbzq
YUlIvCD1m7e7uBAPIIaE2Df53uy+nTczO+/NezOfP6Xnn71qX8A66kcMK7UE4hGZIozwxfHfNVZqtVoortVpR9FPYiWASftZgT3r+H+g
93SMCO2v93wDYRMJIkk0Ek1EM9FCpPwQgDSRIbLELqKV2F33oR2DEWyNTFgqjCVqgzra16pWmFNKKCPPUsEQujc9fgaGjG8EuWfj8/bp
LKYxg6uYYD3N+m/HD2kjOnqdRi38M9rs+FE6luvJbWXshM0oELcwMfOxIVFViDNwLPCU8NL8IGeFr8R53NDxpFTO5ytDJWwLFWUO40rP
gdNCH58UnlKaxl6ZWUZ4VvgLafdOeJ/EM2BspjrQG9hrSRWk3SPhrvAW6B7fiM4XkXShHZ5oPAm2gqVO0LuuYBxT6DC70Ys2KBfJ04Ol
o2gk38/OyiwuipddXGNxER9xMcviYu6W/j4vgRVYWmfcunx75etpTEz/gF8f64iGuDrJEDLLQHYJ1/GQIUaxfMM5nSw9P9DGvbbgEG3g
9wE6RB6Nnna+90y9Nu7QeWBX6XqwC+hYdPz0azMN23uIH8zAy5KkfUqubkdnzXZsFkdtIr/ImejntIzuUHf5+eLcqYnh4xdEfkjkh4Xf
FcntSP/3RH7fvwIYLSIzVgO6aWSDe4EFNUCPr+Am3dkXK198hltBr84Uxa2i7fCwoYoUVbhPxjHJD/tkKRz+jsqhEzn04AjrLuE5NkjL
ujp6fYvUmqZujNNR0l0QlQvfMax/1hv0f9SzI8ucQszrlNr0Doos4Tl/MLCB5KqeDtf9Rgav5UJUiLR6q1L6J6K2n7SzRDThSTwo2weI
tXlQujfXXLDMwJbbQr8A/ZMj9QAOAAA=
XLS
import_file "$work/costs.xls" |
  jq -e '.file.format == "xls" and .sheet == "Kosten" and .counts.entries == 1 and .rows[0].entries[0].amountMinor == 450' >/dev/null
# A hostile workbook (a sheetData closed under another prefix, then a hyperlink over the whole sheet: SheetJS expanded it
# cell by cell, 500 MB from 1.6 KB) is refused by the parser's own XML reader before SheetJS sees anything.
tr -d '\n' <<'XLSX' | base64 -d >"$work/hostile.xlsx"
UEsDBBQAAAAIAKqBfl0cdPw42QAAAPYBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbK2RvW7DMAyEX8XQWkRMO3Qo4ixt17ZDX4CV6Viw
/iAyqfv2lZWfIUgyZSIk3t13AFfff4m4mbwL3KpBJL0AsBnII+uYKJRNH7NHKc+8gYRmxA3B03L5DCYGoSALmTPUevVGPW6dNO9T+WYb
Q6syOVbN6144s1qFKTlrUMoedqE7oywOBF2cVcODTfxQBAouEubNdcDB97mjnG1HzRdm+UBfVDA5+I15/Ilx1LdDLrSMfW8NddFsfbFo
Tpmw44FIvNN1ao82HHvf4FcxQx2Pdy5yyj/2gHru9T9QSwMEFAAAAAgAqoF+Xf5bhnKJAAAA8AAAAAsAAABfcmVscy8ucmVsc43POw7C
MBAE0KtEPkA2UFCg2BVNWsQFjLP+yJ+1bCPC7XFJEAXlakdvNPMVg2yOUrUu12GLIVXObGv5DFCVxSjrSBlT/2gqUbZ+FgNZKi8NwnGa
TlA+DSZ25rCsnJVlPbDh9sr4j01aO4UXUo+Iqf2o+Ep0WRaDjbMtwJOKvxP5saMMxAy7geINUEsDBBQAAAAIAKqBfl3PA/YwrQAAAAoB
AAAPAAAAeGwvd29ya2Jvb2sueG1sjY/LDoIwEEV/pZm9FlwYQ3hsjAlxqx9QYYAG2iEz9fH5NiB7V/M+d25efdykXshiyReQ7hNQ6Btq
re8LuN8uuxNUZf4mHh9Eo4rbXgoYQpgzraUZ0BnZ04w+TjpiZ0IsudcyM5pWBsTgJn1IkqN2xnpYCRn/w6Cusw2eqXk69GGFME4mxF9l
sLNAmS8K8ovKG4cFXEkCRqmlV7fRFijObEy4blPQZa63M705K79QSwMEFAAAAAgAqoF+XfCmYoGmAAAAFwEAABoAAAB4bC9fcmVscy93
b3JrYm9vay54bWwucmVsc43PSwrCMBAA0KuE2dtpXYhI025E6FbqAUI6bUKbD0n83d7gQiy4cDXM7w1Ttw+zsBuFqJ3lUBUlMLLSDdpO
HC79abOHtqnPtIiUJ6LSPrK8YiMHlZI/IEapyIhYOE82d0YXjEg5DRN6IWcxEW7Lcofh24C1ybqBQ+iGClj/9PSP7cZRSzo6eTVk048T
eHdhjoooZVSEiRKHTyniO1RFVgGbGlcfNi9QSwMEFAAAAAgAqoF+XUXjX9jTAAAAVQEAABgAAAB4bC93b3Jrc2hlZXRzL3NoZWV0MS54
bWx1kE2OwjAMha+SyQFwO5phRlUaNAjNhiUbtlExNKJJKsf83R63Qqgs2ETOs7/nJ5vFNXTqjJR9irUuZ4VeWHNJdMwtIivpxlzrlrmv
AHLTYnB5lnqM0tknCo7lSwfIPaHbjVDo4LMo5hCcj9qaUVs5dtZQuiiSLaI2Q/FXasW19rHzETdMovtsDVsZPwUDbA0MAjQPYPkOWCKT
O7wSIOvkvVaTBO2tRxL4KDPPWhHuhzDV9n9VFl+/3z9zrbrUOB6Psk6ZMX5IWBC7qQNMnOF5NHsHUEsBAhQAFAAAAAgAqoF+XRx0/DjZ
AAAA9gEAABMAAAAAAAAAAAAAAAAAAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAAUAAAACACqgX5d/luGcokAAADwAAAACwAAAAAA
AAAAAAAAAAAKAQAAX3JlbHMvLnJlbHNQSwECFAAUAAAACACqgX5dzwP2MK0AAAAKAQAADwAAAAAAAAAAAAAAAAC8AQAAeGwvd29ya2Jv
b2sueG1sUEsBAhQAFAAAAAgAqoF+XfCmYoGmAAAAFwEAABoAAAAAAAAAAAAAAAAAlgIAAHhsL19yZWxzL3dvcmtib29rLnhtbC5yZWxz
UEsBAhQAFAAAAAgAqoF+XUXjX9jTAAAAVQEAABgAAAAAAAAAAAAAAAAAdAMAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbFBLBQYAAAAA
BQAFAEUBAAB9BAAAAAA=
XLSX
hostile_status="$(curl -sS -o "$work/hostile.json" -w '%{http_code}' -H "Authorization: Bearer $import_token" \
  "$base/api/v1/costs/import" -F "file=@$work/hostile.xlsx" --form-string 'options={"dryRun":true}')"
[ "$hostile_status" = 400 ] || fail "hostile workbook answered $hostile_status"
jq -e '.error.details.code == "unreadable"' "$work/hostile.json" >/dev/null

step "mcp over http"
mcp_token="$(session -X POST "$base/api/v1/tokens" \
  -d '{"name":"smoke mcp","kind":"mcp","scopes":["read"]}' | jq -r '.token')"
mcp_headers=(-H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream')
mcp() { curl --fail-with-body -sS -H "Authorization: Bearer $mcp_token" "${mcp_headers[@]}" "$base/api/v1/mcp" "$@"; }
mcp -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' |
  jq -e '.result.serverInfo.name == "hauswart"' >/dev/null
mcp -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' |
  jq -e '[.result.tools[].name] | index("list_upcoming") != null and index("create_task") == null' >/dev/null
mcp -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"whoami","arguments":{}}}' |
  jq -e '.result.isError != true and (.result.content[0].text | contains("Smoke Test"))' >/dev/null
# no token, a foreign origin and the session cookie are all refused; a stateless server opens no stream
expect_status 401 -X POST "$base/api/v1/mcp" "${mcp_headers[@]}" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
expect_status 403 -X POST "$base/api/v1/mcp" "${mcp_headers[@]}" -H "Authorization: Bearer $mcp_token" -H "Origin: $evil" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
expect_status 403 -X POST "$base/api/v1/mcp" "${mcp_headers[@]}" -b "$jar" -H "Origin: $base" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
expect_status 405 "$base/api/v1/mcp" -H "Authorization: Bearer $mcp_token" -H 'Accept: text/event-stream'
expect_status 405 -X DELETE "$base/api/v1/mcp" -H "Authorization: Bearer $mcp_token"

step "calendar feed"
feed="$(session -X POST "$base/api/v1/calendar-feeds" -d '{"name":"smoke"}' | jq -r '.url')"
curl --fail-with-body -sS "$feed" | grep -q '^BEGIN:VCALENDAR' || fail "feed is not an iCalendar document"

step "installable app: manifest, service worker, offline page (anonymous)"
# A browser fetches the manifest without credentials and the worker before anybody signs in. No
# cookie and no token below: all three are public and hold no user data.
header() { tr -d '\r' <"$1" | grep -i "^$2:" | head -n 1 | cut -d: -f2- | sed 's/^ *//'; }
curl --fail-with-body -sS -D "$work/manifest.headers" -o "$work/manifest.json" "$base/manifest.webmanifest"
[ "$(header "$work/manifest.headers" content-type)" = "application/manifest+json" ] ||
  fail "manifest content type is '$(header "$work/manifest.headers" content-type)'"
jq -e '.name == "hauswart" and .display == "standalone" and .start_url == "/" and .scope == "/"
  and ([.icons[] | select(.sizes == "192x192" and .purpose == "any")] | length == 1)
  and ([.icons[] | select(.sizes == "512x512" and .purpose == "any")] | length == 1)
  and ([.icons[] | select(.sizes == "512x512" and .purpose == "maskable")] | length == 1)' \
  "$work/manifest.json" >/dev/null || fail "manifest is incomplete"
for icon in $(jq -r '.icons[].src' "$work/manifest.json") /icons/apple-touch-icon.png; do
  expect_status 200 "$base$icon"
done
curl --fail-with-body -sS -D "$work/sw.headers" -o "$work/sw.js" "$base/sw.js"
case "$(header "$work/sw.headers" content-type)" in "text/javascript"*) ;; *) fail "service worker content type is '$(header "$work/sw.headers" content-type)'" ;; esac
[ "$(header "$work/sw.headers" cache-control)" = "no-cache" ] || fail "service worker must be served with Cache-Control: no-cache"
[ "$(header "$work/sw.headers" x-content-type-options)" = "nosniff" ] || fail "service worker lacks the hook's security headers"
grep -q 'SKIP_WAITING' "$work/sw.js" || fail "sw.js is not the service worker of src/service-worker"
sw_etag="$(header "$work/sw.headers" etag)"
[ -n "$sw_etag" ] || fail "service worker has no ETag"
expect_status 304 -H "If-None-Match: $sw_etag" "$base/sw.js"
expect_status 200 "$base/offline"
# The worker serves the offline page in place of any app page (/tasks/12, /d/<slug>), so its asset links
# must not depend on its own address: "./_app/..." would resolve to /tasks/_app/... and leave it unstyled.
curl --fail-with-body -sS -o "$work/offline.html" "$base/offline"
if grep -Eq '(href|src)="\.{1,2}/' "$work/offline.html"; then
  fail "the offline page links assets relative to its own address: $(grep -Eo '(href|src)="\.{1,2}/[^"]*"' "$work/offline.html" | head -n 3 | tr '\n' ' ')"
fi
grep -Eq 'href="/_app/immutable/assets/[^"]+\.css"' "$work/offline.html" || fail "the offline page links no absolute stylesheet"
# Every file the worker precaches must be served (a 404 makes the worker's install fail, so the app
# would never become installable offline). The worker carries SvelteKit's file list (`{path:`...`}`,
# relative to the root) and precaches a part of it plus /offline: check the whole list.
{ grep -Eo '\{path:`[^`]+`' "$work/sw.js" | sed -E 's/^\{path:`//; s/`$//'; echo offline; } >"$work/precache.txt"
precached="$(wc -l <"$work/precache.txt")"
[ "$precached" -gt 10 ] || fail "found only $precached precache entries in sw.js"
# one curl for all of them: the connection is reused instead of opening hundreds
fetch_args=()
while IFS= read -r precache_url; do fetch_args+=(-o /dev/null "$base/$precache_url"); done <"$work/precache.txt"
served="$(curl -sS -w '%{http_code}\n' "${fetch_args[@]}" | grep -c '^200$' || true)"
[ "$served" = "$precached" ] || fail "only $served of $precached precached files are served with 200"
echo "precached files: $precached"
# nothing else changed: the API still needs its credentials, and public files stay public
expect_status 401 "$base/api/v1/tokens"
expect_status 200 "$base/api/v1/health"

step "openapi"
api "$base/api/v1/openapi.json" | jq -e '.openapi | startswith("3.1")' >/dev/null

printf '\nsmoke test passed\n'
