# Mutiny Meetings

**Reviewing a live project?** Open its model and branch and select **Meet** beside Compare. You can start from a plan. Walk opens in 3D and other people can join the same call. Use **Copy link** for teammates with project access. Point with **P** or bring everyone to the detail under discussion. Changes to the building appear in the walk.

**Want a lobby of your own?** Create a blank model under your account. Ask your connected assistant to preview the [meeting-lobby example](../../packages/bim-script/examples/meeting-lobby.ts), review it and apply it. Share that model with the intended participants and press **Meet** there. Reopen it for the next call. Each owner's model has its own access list and meeting. Keep client projects separate. A lobby invitation grants no access to another model.

## Standalone rooms

The optional standalone service below is for invite-only gatherings and shared file snapshots. It runs on its own origin. Its host code and room limits apply only to this service. Project meetings need neither that code nor an export.

![A custom title, tagline and orange accent on the join card and lobby wall](images/lobby.jpg)

## Try it with two tabs

Use Node 22.13 or later. From the root of the MutinyBIM checkout, run these commands.

```sh
npm ci
npm run meetings
```

1. Open [the local lobby](http://127.0.0.1:3096/). **Edit banner** changes the title, tagline and accent for this room. Type your display name and choose **Start meeting**. The mic starts muted.
2. **Invite** copies the guest link. Paste it into a fresh tab and join with another name. A loopback address works only on the same computer. See [Hosting](#hosting) to test across devices.
3. Use **WASD** to walk. Move your mouse or hold the **arrow keys** to look. Hold the mouse near any edge to keep turning. Double-tap **Space** to fly or land. In flight, hold **E** or **Space** to rise, **Q** to descend and **Shift** to boost. On touchscreens, swipe to look and hold the on-screen arrows to move.
4. **Try sample** takes everyone into Northline Studio. **Return to lobby** brings them back. **Open model** loads a local Mutiny geometry export. Anyone joining late goes to the group's current space.
5. Select the people count, then **Go to** beside a name. Only your avatar moves. If the other person is flying or surrounded by obstacles, ask them to stand on an open floor and try again.
6. **Leave → End for everyone** closes the invite. Keep the host tab open during file sharing. Reloading the host tab restores host controls if session storage is available, but drops the shared file.

![A guest sees the host avatar, walking tips and meeting controls](images/guest.jpg)

## Bring a Mutiny model

In a separate terminal, run `npm run demo`. Open the [Showcase](http://127.0.0.1:3095/m/showcase-demo?view=plan), select a small group of elements, and use **Export 3D / DWG → GLB**. Review the export before sharing. Choose **Open model** in the lobby and select the file. This is a snapshot. Meeting participants cannot change the original project through this app.

For a script-driven export, see the [runnable 3D export example](../../packages/bim-script/examples/export-3d-object.ts). The existing `documents.exportModel` operation can also scope a GLB to selected elements. Review its export manifest and follow the host's approval flow. Opening a meeting never grants project permissions.

The loader accepts flat, indexed geometry from the Mutiny mesh writer. It rejects linked resources, textures, nested scene graphs, animations and arbitrary third-party files. Limits include 48 MiB total, 12 MiB of JSON, 12,000 parts and two million triangles. If a file is too large, export a smaller selection. A host shares the **entire file** directly with every connected guest, including late arrivals. Each recipient can keep a copy. Use synthetic models or files cleared for every attendee.

## Hosting

Use a **dedicated HTTPS origin and one Node process**. Serve the entire origin from Meetings. Keep it outside any parent-domain cookie scope used by another app. Meetings uses no cookies, external sign-in, CORS, database or object storage. Give it its own host code, relay credentials and runtime. Keep request bodies, authorization headers and invite links out of logs.

Each process holds up to 64 rooms of eight people. A room expires two hours after creation. A session expires after 45 seconds of inactivity. A restart, deploy or machine replacement drops every room. Schedule maintenance between meetings and leave scale-to-zero off.

**An invite grants access.** Names are self-entered. Anyone with the link can join until the room fills, expires or ends. Keep the creation code separate. The host key lives in the creating tab's session storage and host actions also require a live ticket. Ending the room closes admission and signaling. Already issued relay credentials may work until their own expiry. For protected content, enforce membership at a dedicated gateway across the whole origin.

### Configure the process

Run the shell examples in Bash from the repository root, with command tracing off. Substitute your own DNS name, without a path or trailing slash. Generate a fresh code and store it in a password manager for hosts. Use your platform's secret manager for runtime values. Never commit them or pass them as Docker build arguments.

```sh
read -rp 'Dedicated meeting hostname: ' MEETINGS_HOST
export MEETINGS_ORIGIN="https://$MEETINGS_HOST"
export MEETINGS_HOST_CODE="$(openssl rand -hex 32)"
```

Without `MEETINGS_ORIGIN`, the process listens only on loopback. With it, the process listens on all interfaces and requires a host code of 16–256 characters. The default `PORT` is 3096. Terminate TLS at the edge following the [transport policy](../../docs/CRYPTOGRAPHY.md). Preserve the exact public Host and browser Origin. Health probes must send the public Host too. Block direct backend access.

Each client IP gets six create attempts per 15 minutes, 24 joins per minute and 480 other API calls per ten seconds. These include failed attempts. Each window holds at most 4,096 addresses. A full table rejects new addresses until reset. Set `MEETINGS_TRUST_PROXY=true` only when your sole ingress **overwrites** `Fly-Client-IP` with one verified address. Fly Proxy supplies this header. Otherwise the socket IP applies, so users behind a proxy share limits. Set relay bandwidth and allocation quotas separately.

### Choose one relay configuration

The [ICE provider](../../packages/bim-meetings/src/ice.ts) issues credentials after a host creates a room or a participant joins with a valid invite. Credentials last at most two hours and are capped to the remaining room lifetime. A page load, invite preview or signaling poll cannot mint credentials.

**Self-hosted coturn.** Enable `use-auth-secret`, configure your realm and set coturn's `static-auth-secret` to the same randomly generated secret as the app. Keep both clocks synchronized. Configure your relay's external address, firewall, relay port range and certificate for TURN over TLS. Block relaying to private, loopback and metadata addresses. Enter a comma-separated list of up to eight URLs, using `turn:`, `turns:` and optionally `stun:`.

```sh
read -rp 'Relay hostname: ' RELAY_HOST
export MEETINGS_TURN_URLS="stun:$RELAY_HOST:3478,turn:$RELAY_HOST:3478?transport=udp,turns:$RELAY_HOST:5349?transport=tcp"
read -rsp 'coturn shared secret: ' MEETINGS_TURN_SHARED_SECRET
echo
export MEETINGS_TURN_SHARED_SECRET
```

The app generates a random username suffix and signs the expiry and suffix locally using coturn's required HMAC-SHA1 format. The browser receives only the resulting temporary access. This mode needs no third-party API.

**Cloudflare Realtime TURN.** Create a dedicated TURN key and credentials-generation token. Copy the HTTPS origin from Cloudflare's official Realtime TURN generate-ICE-servers endpoint, stopping before `/v1/turn/keys/`. Verify the hostname before setting the token. This is the only destination for the bearer token. The app rejects redirects. Restrict outbound traffic to that endpoint where possible.

```sh
read -rp 'Verified TURN API origin: ' MEETINGS_CF_TURN_API_ORIGIN
read -rp 'TURN key ID: ' MEETINGS_CF_TURN_KEY_ID
read -rsp 'TURN API token: ' MEETINGS_CF_TURN_API_TOKEN
echo
export MEETINGS_CF_TURN_API_ORIGIN MEETINGS_CF_TURN_KEY_ID MEETINGS_CF_TURN_API_TOKEN
export MEETINGS_CF_TURN_TTL_SECONDS=7200
```

The TTL defaults to 7,200 seconds and is capped there. The server reserves two seconds of room lifetime for the API call. A timeout, invalid response or upstream failure falls back to configured STUN only, or an empty ICE list. Existing direct connectivity, walking and server chat can still work.

**Optional static settings.** `MEETINGS_ICE_SERVERS` accepts a JSON array of up to eight ICE server objects. It defaults to `[]`. Configure STUN for discovery or as a Cloudflare fallback. For example, with `RELAY_HOST` set, run the following.

```sh
export MEETINGS_ICE_SERVERS="$(printf '[{"urls":"stun:%s:3478"}]' "$RELAY_HOST")"
```

Legacy static credentials are visible to local participants. Public mode warns at startup and drops credentials and relay entries from a credentialed list. Keep permanent secrets out of this JSON.

### Deploy to Fly.io

Install the Fly CLI and sign in. Start with a new app. The template leaves the app name to the CLI. Generate the ignored local config so the health check uses your real Host. Run these commands in the same shell as the configuration above.

```sh
read -rp 'New Fly app name: ' APP
CONFIG=apps/mutiny-meetings/fly.toml
sed "s/MEETINGS_HOST/$MEETINGS_HOST/g" "$CONFIG.example" > "$CONFIG"
fly apps create "$APP"
fly config validate --config "$CONFIG" --app "$APP"
fly ips allocate-v6 --app "$APP"
fly ips allocate-v4 --shared --app "$APP"
fly certs add "$MEETINGS_HOST" --app "$APP"
```

Create the DNS records Fly reports for the hostname and certificate validation. Import only the configured variables over stdin. Use a fresh shell if switching providers and unset any old provider secrets on the deployment.

```sh
for key in MEETINGS_ORIGIN MEETINGS_HOST_CODE MEETINGS_ICE_SERVERS \
  MEETINGS_TURN_URLS MEETINGS_TURN_SHARED_SECRET MEETINGS_CF_TURN_API_ORIGIN \
  MEETINGS_CF_TURN_KEY_ID MEETINGS_CF_TURN_API_TOKEN MEETINGS_CF_TURN_TTL_SECONDS
do
  if [[ -n ${!key:-} ]]; then printf '%s=%s\n' "$key" "${!key}"; fi
done | fly secrets import --stage --app "$APP"
fly deploy --ha=false --config "$CONFIG" --app "$APP"
fly certs check "$MEETINGS_HOST" --app "$APP"
fly status --app "$APP"
fly checks list --app "$APP"
```

Confirm exactly one running machine. `--ha=false` avoids creating standby replicas on initial deploy. The minimum running count alone does not limit the number of replicas. If changing domains, regenerate the config and update the origin and certificate together.

### Deploy to another container host

Build from the repository root. The image runs as the unprivileged Node user. Publish the port only to a local TLS reverse proxy or equivalent private ingress. Pass the configured variables at runtime.

```sh
docker build -f apps/mutiny-meetings/Dockerfile -t mutiny-meetings .
docker run --rm -p 127.0.0.1:3096:3096 \
  -e MEETINGS_ORIGIN -e MEETINGS_HOST_CODE -e MEETINGS_TRUST_PROXY \
  -e MEETINGS_TURN_URLS -e MEETINGS_TURN_SHARED_SECRET -e MEETINGS_ICE_SERVERS \
  -e MEETINGS_CF_TURN_API_ORIGIN -e MEETINGS_CF_TURN_KEY_ID \
  -e MEETINGS_CF_TURN_API_TOKEN -e MEETINGS_CF_TURN_TTL_SECONDS mutiny-meetings
```

Allow at least ten seconds for shutdown. SIGINT and SIGTERM stop admission and allow up to five seconds to drain requests.

### Verify a deployment

```sh
curl -fsSi "$MEETINGS_ORIGIN/healthz"
curl -fsSI "$MEETINGS_ORIGIN/"
curl -si -H 'Origin: null' -H 'Content-Type: application/json' -d '{}' "$MEETINGS_ORIGIN/api/config"
```

1. Expect HTTP 200 with `{"ok":true}`, HTTP 200 for the lobby, and HTTP 403 for the foreign origin. Check all three for the [security headers](security.ts), including CSP, no-store, no-referrer, noindex, nosniff and the camera and microphone policies. No response should set a cookie or allow cross-origin access.
2. Check that a wrong code fails. Create a room with the real code on Wi-Fi. Send only the invite to a guest on cellular. Confirm conversation in both directions and share a changing screen. Check the browser's WebRTC diagnostics for a selected candidate pair using `relay` on a network that requires TURN. A direct connection alone cannot confirm relay operation.
3. Share a small approved GLB via **Open model**. Check that the guest can walk around it, then join from a fresh tab and verify the late transfer. End for everyone and confirm the old invite fails. Avoid saving network traces containing tickets or relay credentials.

### Voice and network behavior

Browsers need a secure context for microphones and screen capture. WebRTC carries audio, screen video, chat, movement and files between peers. The server sees connection metadata, including possible network addresses, and recent positions. No recording is built in. The meeting server does not relay media. If a direct connection is lost the browser retries once. Open the people count and choose **Retry connection** for another attempt. Voice, screen sharing and model transfers need a working peer connection.

You can still walk and chat when WebRTC is unavailable. For each recipient without a usable direct channel, the meeting server relays the message as readable text. It keeps pending messages in memory for up to 30 seconds and limits bursts. Delivery is best effort. A late arrival receives no chat history. Each tab shows up to 120 messages.

## Contributing

- [Game runtime](../../packages/bim-viewer-3d/src/game-runtime.ts) exports the editor's walking controller and avatars. Change movement there and rebuild the app. The guest view uses visible-cursor mode.
- [Room authority](room.ts) checks tickets, stages and queue bounds. [HTTP adapter](server.ts) handles origin and host code checks.
- [Banner](src/banner.js), [lobby](src/lounge.js), [WebRTC](../../packages/bim-meetings/src/mesh.ts) (shared with the editor) and [GLB validation](src/building.js) can be worked on independently.
- Run `npm run meetings:test`, `npm run typecheck:meetings`, `npm run meetings:build` and `npm run check:changed`. Restart `npm run meetings` after changes.
