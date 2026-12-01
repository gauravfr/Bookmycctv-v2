# BookMyCCTV mobile operations guide

## Local development

From PowerShell:

```powershell
Set-Location 'C:\Users\pande\Downloads\BookMyCCTV-V2'
$env:EXPO_PUBLIC_API_BASE_URL = 'https://api.buy360online.in'
npm install
npx expo start --clear --workspace=@bookmycctv/mobile
```

Expo Go can be used for UI, authentication, forms, and API testing. Modern Expo SDKs do not support Android remote push notifications in Expo Go. Actual push testing requires a locally built native development client; do not start an EAS cloud build or upload credentials without approval.

## Firebase Android setup

1. Open Firebase Console and select or create the real BookMyCCTV project.
2. Register an Android application with package name `com.bookmycctv.mobile`.
3. Download the genuine `google-services.json`.
4. Store it outside source control, then set its path before native prebuild/build:

```powershell
$env:GOOGLE_SERVICES_JSON = 'C:\secure\bookmycctv\google-services.json'
npx expo config --type public
```

Confirm that the resolved `android.googleServicesFile` is present. Configure the matching FCM V1 service-account credential in the approved push-delivery environment. Never commit either JSON credential. The app creates the `security-alerts` Android channel, requests permission, registers one stable device identifier, refreshes changed tokens, and revokes the registered token at logout. Notification failure does not block login.

## Roles

- Platform Admin manages installer organizations and their administrators. The organization code is a stable tenant identifier used to distinguish businesses; choose a short unique code that will not need renaming.
- Installer Admin creates client accounts, registers CCTV devices, tests real connectivity, discovers channels, and assigns camera permissions. Saving a device record does not prove that the camera is reachable or streamable.
- Client sees only assigned cameras and granted capabilities. Clients never enter device addresses, RTSP URLs, ports, or device credentials.

## Device registration

Collect the device brand/type, local hostname or IPv4 address, device username/password, RTSP/HTTP/ONVIF ports, or one complete RTSP URL. Never request a public port-forward solely for BookMyCCTV.

Hostname/IP mode uses separate RTSP (normally 554), HTTP (normally 80), and configurable ONVIF ports. Direct RTSP mode accepts a complete `rtsp://` URL and omits the separate host/port fields. Credentials may be embedded in that URL or entered separately, but never both. The backend strips embedded credentials, encrypts all sensitive values, applies the same destination allowlist/SSRF policy, and never returns secrets.

RTSP media is UDP-only. Existing database rows that say TCP are retained for compatibility, but new registrations and media-gateway configuration use UDP and do not fall back to TCP. A camera that cannot deliver UDP media must produce a clear connection failure.

## Remote connectivity

A VPS cannot reach customer addresses such as `192.168.x.x` through NAT or CGNAT. `LOCAL_LAN` works only when the API/media services have an authorized route to the device. `SECURE_GATEWAY` enrollment exists but its outbound command/media relay is not implemented. Vendor Cloud has no configured authorized integration; both methods remain unavailable in the registration UI.

Production remote access requires an installer-managed outbound gateway or an approved private VPN route, device identity, tenant-bound authorization, certificate rotation, health reporting, and a UDP-capable media path. Do not expose RTSP, ONVIF, or recorder administration ports directly to the public internet. Hardware testing requires a reachable CCTV device that supports UDP, the customer-side network route/gateway, and test accounts with assigned cameras.

## Validation and release

Run locally:

```powershell
Set-Location 'C:\Users\pande\Downloads\BookMyCCTV-V2'
npm run typecheck
npm run lint
npm run test --workspace=@bookmycctv/mobile
npm run test --workspace=@bookmycctv/api
```

Before release, validate safe areas, gesture and three-button navigation, keyboard behavior, scrolling, light/dark themes, first-login password change, each role's navigation, real UDP streaming, Firebase delivery, logout token revocation, and tenant isolation on physical Android devices. Backend changes must be deployed and any final APK built only after explicit approval.

## Manual VPS deployment checklist

Review and back up the current Compose configuration and environment first. Preserve MongoDB volumes and never use `docker compose down -v`.

1. In `/opt/bookmycctv-v2/app`, record the current Git revision or create a filesystem backup of the files being replaced.
2. Update the API device model, schema and service files, the MediaMTX gateway service, and `infrastructure/docker/mediamtx.yml`. Update related Docker build files only when they differ from the reviewed local source.
3. No destructive database migration is required. Existing devices without `configurationMode` continue as Host mode; legacy TCP values remain stored but runtime playback is UDP-only. New optional authentication and encrypted URL fields are additive.
4. Keep the existing credential-encryption key variables unchanged. No new production secret is required for Direct RTSP. Firebase client and FCM V1 credentials are separate and must not be placed in the API source tree.
5. Rebuild only the changed API image and restart the API and MediaMTX services using the repository's existing Compose service names. Do not remove volumes.
6. Verify API/container health, MediaMTX health, login for each role, existing device listing, an open Direct RTSP registration, a protected Direct RTSP registration, connection testing, camera creation/discovery, assignment authorization and client playback.
7. Confirm that an unapproved destination is still rejected by network policy and that API responses/logs contain neither passwords nor credential-bearing RTSP URLs.

Rollback by restoring the recorded source revision/configuration and rebuilding/restarting the same API and MediaMTX services. Keep MongoDB and all named volumes attached. Additive device fields can remain in MongoDB; older code ignores them. If rollback is needed after creating Direct RTSP devices, leave those records intact and avoid operating on them until the compatible API is restored.
