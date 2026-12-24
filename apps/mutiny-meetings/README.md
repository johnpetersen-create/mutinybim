# Mutiny Meetings

Meet in a walkable rooftop lobby. Talk, share a screen, chat and explore a building independently. A host can move everyone into the same space while each person controls their own view.

![A custom title, tagline and orange accent on the join card and lobby wall](images/lobby.jpg)

## Try it with two tabs

Use Node 22.13 or later. From the root of the MutinyBIM checkout, run these commands.

```sh
npm ci
npm run meetings
```

1. Open [the local lobby](http://127.0.0.1:3096/). **Edit banner** changes the title, tagline and accent for this room. Type your display name and choose **Start meeting**. The mic starts muted.
2. **Invite** copies the guest link. Paste it into a fresh tab and join with another name. A loopback address works only on the same computer. See [Hosting](#hosting) to test across devices.
3. Use **WASD** or the **arrow keys** to walk. Move your mouse to look. Hold it near any edge to keep turning. Double-tap **Space** to fly or land. In flight, hold **Space** to rise, **Q** to descend and **Shift** to boost. On touchscreens, swipe to look and hold the arrows to move.
4. **Try sample** takes everyone into Northline Studio. **Return to lobby** brings them back. **Open model** loads a local Mutiny geometry export. Anyone joining late goes to the group's current space.
5. Select the people count, then **Go to** beside a name. Only your avatar moves. If the other person is flying or surrounded by obstacles, ask them to stand on an open floor and try again.
6. **Leave → End for everyone** closes the invite. Keep the host tab open during file sharing. Reloading the host tab restores host controls if session storage is available, but drops the shared file.

![A guest sees the host avatar, walking tips and meeting controls](images/guest.jpg)

## Bring a Mutiny model

In a separate terminal, run `npm run demo`. Open the [Showcase](http://127.0.0.1:3095/m/showcase-demo?view=plan), select a small group of elements, and use **Export 3D / DWG → GLB**. Review the export before sharing. Choose **Open model** in the lobby and select the file. This is a snapshot. Meeting participants cannot change the original project through this app.

For a script-driven export, see the [runnable 3D export example](../../packages/bim-script/examples/export-3d-object.ts). The existing `documents.exportModel` operation can also scope a GLB to selected elements. Review its export manifest and follow the host's approval flow. Opening a meeting never grants project permissions.

The loader accepts flat, indexed geometry from the Mutiny mesh writer. It rejects linked resources, textures, nested scene graphs, animations and arbitrary third-party files. Limits include 48 MiB total, 12 MiB of JSON, 12,000 parts and two million triangles. If a file is too large, export a smaller selection. A host shares the **entire file** directly with every connected guest, including late arrivals. Each recipient can keep a copy. Use synthetic models or files cleared for every attendee.

## Hosting

This is a single-process prototype for small, trusted groups. One Node process serves the client, checks host actions and relays connection setup and positions. No database or external sign-in is required. One process supports up to 64 rooms with eight people each. Each room expires two hours after creation. Restarting the process clears all rooms. A stale session loses its ticket after 45 seconds. Closing the room invalidates its link.

**An invite grants access.** Display names are self-entered. Anyone with the link can join until the room fills, expires or ends. Keep the host code separate. The host key stays in the creating tab's session storage and is checked alongside a live connection ticket. For protected content, enforce identity and membership at a trusted gateway across the whole origin, rate-limit requests and review retention and revocation before use.

| Setting | Behavior |
| --- | --- |
| PORT | Defaults to 3096 |
| MEETINGS_ORIGIN | Absent binds only to 127.0.0.1. Setting the exact public HTTPS origin, without a trailing slash, enables listening on all interfaces behind a TLS proxy |
| MEETINGS_HOST_CODE | Required with a public origin. Use a random secret of 16–256 characters. Only room creation needs it |
| MEETINGS_ICE_SERVERS | Optional JSON list of WebRTC ICE servers. Defaults to an empty list. Example value is `[{"urls":"stun:stun.example.org:3478"}]` |

For a container, build from the repository root. Set the real origin and host code through your hosting platform's secret settings. The example assumes a reverse proxy on the host.

```sh
docker build -f apps/mutiny-meetings/Dockerfile -t mutiny-meetings .
docker run --rm -p 127.0.0.1:3096:3096 -e MEETINGS_ORIGIN -e MEETINGS_HOST_CODE -e MEETINGS_ICE_SERVERS mutiny-meetings
```

For a managed host such as Fly.io, run one always-on machine with internal port 3096 and a GET health check at `/healthz`. Use a dedicated hostname and route the entire origin to the app. Preserve the public Host and Origin headers. Terminate HTTPS at the edge following [the project's transport policy](../../docs/CRYPTOGRAPHY.md). Restrict direct access to the backend. Avoid scale-to-zero or multiple replicas until room state and expiry are coordinated across workers.

### Voice and network behavior

Browsers need a secure context for microphones and screen capture. WebRTC carries audio, screen video, chat, movement and files between peers. The server sees connection metadata, including possible network addresses, and recent positions. No recording is built in. The meeting server does not relay media. If a direct connection is lost the browser retries once. Open the people count and choose **Retry connection** for another attempt. Voice, screen sharing and model transfers need a working peer connection.

You can still walk and chat when WebRTC is unavailable. For each recipient without a usable direct channel, the meeting server relays the message as readable text. It keeps pending messages in memory for up to 30 seconds and limits bursts. Delivery is best effort. A late arrival receives no chat history. Each tab shows up to 120 messages.

Configure STUN and a TURN relay for different networks. Joined browsers receive the ICE settings, including any supplied TURN credentials. Only supply credentials safe to disclose to participants. Never paste provider API keys or long-lived relay secrets. For a durable service, integrate short-lived credential issuance and monitor relay usage. Test across two different networks before a real meeting.

## Contributing

- [Game runtime](../../packages/bim-viewer-3d/src/game-runtime.ts) exports the editor's walking controller and avatars. Change movement there and rebuild the app. The guest view uses visible-cursor mode.
- [Room authority](room.ts) checks tickets, stages and queue bounds. [HTTP adapter](server.ts) handles origin and host code checks.
- [Banner](src/banner.js), [lobby](src/lounge.js), [WebRTC](src/peers.js) and [GLB validation](src/building.js) can be worked on independently.
- Run `npm run meetings:test`, `npm run typecheck:meetings`, `npm run meetings:build` and `npm run check:changed`. Restart `npm run meetings` after changes.
