# Publish Digital Asset Links for SMOL on Android

1. Get the SHA-256 fingerprint from the **App signing key certificate** in Play Console's App signing page. Confirm it against the Play-installed APK with `apksigner verify --print-certs path/to/base.apk`. For an approved direct-release or QA channel, use the certificate that actually signs that APK. Keep debug signers out of production.
2. Once you have a real release fingerprint, create `public/.well-known/assetlinks.json` from the statement below. Replace the marker with the certificate's 32-byte SHA-256 digest in uppercase colon-delimited hex. Add a second fingerprint only for an approved signing channel or key rotation.

   ```json
   [
     {
       "relation": [
         "delegate_permission/common.handle_all_urls",
         "delegate_permission/common.get_login_creds"
       ],
       "target": {
         "namespace": "android_app",
         "package_name": "com.tinyanvil.smol",
         "sha256_cert_fingerprints": ["<RELEASE_SIGNING_CERT_SHA256>"]
       }
     }
   ]
   ```

3. In the same change, add a required `existsSync(join(distDir, 'client', '.well-known', 'assetlinks.json'))` check to `scripts/check-worker-config.mjs`. Run `pnpm build` and `pnpm check:worker`. Confirm the file is in `dist/client/.well-known/`, the matching rule in `dist/client/_headers` sets `Content-Type: application/json` and `Cache-Control: public, max-age=300`, and `dist/server/wrangler.json` allows asset-first routing for this path.
4. Coordinate the same signer set with `smol-workflow`'s native `ANDROID_APK_KEY_HASHES` allowlist. The Worker uses unpadded base64url of the same digest bytes. With the public signing certificate in DER format, derive the value using `openssl dgst -sha256 -binary app-signing.der | openssl base64 -A | tr '+/' '-_' | tr -d '='`. Verify native registration from the approved APK and sign-in and deletion with both stored and historical credentials. Confirm a wrong signer is rejected and the existing iOS and web passkey paths still work.
5. After release approval, deploy the built Cloudflare Worker using `pnpm exec wrangler deploy -c dist/server/wrangler.json`. Check the response with a direct GET. It must return `200` with an `application/json` content type, the configured cache header, and no `Location` header.

   ```sh
   curl -fsS -D - https://smol.xyz/.well-known/assetlinks.json -o /tmp/smol-assetlinks.json
   jq -e --arg sha256 "$SMOL_RELEASE_CERT_SHA256" '
     any(.[]; .target.namespace == "android_app"
       and .target.package_name == "com.tinyanvil.smol"
       and (.target.sha256_cert_fingerprints | index($sha256) != null)
       and (.relation | index("delegate_permission/common.handle_all_urls") != null)
       and (.relation | index("delegate_permission/common.get_login_creds") != null))
   ' /tmp/smol-assetlinks.json
   curl -fsS -D - https://smol.xyz/.well-known/apple-app-site-association
   ```

   Set `SMOL_RELEASE_CERT_SHA256` to the fingerprint from step 1 and repeat the assertion for every approved signer. Confirm that the Apple association still returns `200` JSON and includes both `webcredentials` entries.
6. Install from Play Internal Testing and run `adb shell pm verify-app-links --re-verify com.tinyanvil.smol`, then `adb shell pm get-app-links com.tinyanvil.smol`. Once verification finishes, `smol.xyz` should be `verified`. Open a song, artist, and mixtape link, and confirm `/delete-account`, `/privacy`, and `/terms` stay in the browser. Repeat for any separately approved direct-release APK.

See the [Android association and hosting rules](https://developer.android.com/training/app-links/configure-assetlinks) and [Credential Manager prerequisites](https://developer.android.com/identity/credential-manager/prerequisites).

## Account deletion release check

Before submitting `https://smol.xyz/delete-account` under Play Console **App content → Data safety → Data deletion**, verify that both request inboxes receive mail and that staff can privately verify ownership, fulfill a request, and communicate completion. Test it from a signed-out browser on a device without SMOL, using a test account. Include a legacy web account in testing. The native deletion route requires an active session and the account's own passkey, so assisted requests need an authenticated staff fulfillment path that uses the same deletion and cleanup behavior. [Play account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111)
