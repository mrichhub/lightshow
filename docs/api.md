# REST and SSE

OpenAPI is generated from Fastify TypeBox request and response schemas at `/v1/docs/` (interactive UI) and `/v1/docs/json`. Authenticate through the UI cookie or use an administrative token in Swagger's Authorize dialog. All routes use `/v1`; there is no `/api` prefix.

Administrator endpoints require the Secure session cookie or an administrative Bearer token, except login/health. Device endpoints require a device Bearer token; init additionally accepts a hardware-bound enrollment token. Cookie-authenticated mutations require `Origin: <PUBLIC_ORIGIN>`. All data is JSON except the SSE response. Failures return `{error,message,statusCode}` with 400 validation, 401 authentication, 403 authorization/origin, 404 missing resource and 409 state/version conflicts.

| Method     | Route                     | Body / result                                                                 |
| ---------- | ------------------------- | ----------------------------------------------------------------------------- |
| GET        | `/v1/health`              | Database and MQTT readiness; `{ok}`                                           |
| POST       | `/v1/auth/login`          | `{password}`; sets revocable session cookie                                   |
| POST       | `/v1/auth/logout`         | Revokes current session, clears cookie                                        |
| GET        | `/v1/auth/session`        | `{authenticated:true}` or 401                                                 |
| GET        | `/v1/auth/tokens`         | Administrative token metadata, never secrets                                  |
| POST       | `/v1/auth/tokens`         | `{name,days}`; `{id,token}`, secret shown once                                |
| DELETE     | `/v1/auth/tokens/:id`     | Revokes administrative token                                                  |
| POST       | `/v1/enrollments`         | `{hardwareId,minutes}`; `{id,token,expiresAt}`                                |
| POST       | `/v1/devices/init`        | `{hardwareId,board}`; `{deviceId,token?,config,mqtt:{url,username,password}}` |
| GET        | `/v1/devices/config`      | Authenticated device's authoritative config                                   |
| POST       | `/v1/devices/heartbeat`   | Diagnostics; `{ok,configVersion}`                                             |
| GET        | `/v1/devices`             | Array of devices with config                                                  |
| GET        | `/v1/devices/:id`         | Device record                                                                 |
| PATCH      | `/v1/devices/:id`         | `{name?,config?,expectedVersion}`; updated record                             |
| POST       | `/v1/devices/:id/refresh` | Request device configuration refetch                                          |
| POST       | `/v1/devices/:id/revoke`  | Disable MQTT and revoke REST credential                                       |
| DELETE     | `/v1/devices/:id`         | Delete revoked, unmapped device for recovery                                  |
| GET        | `/v1/status`              | Current diagnostic records                                                    |
| GET / POST | `/v1/elements`            | List / create logical elements                                                |
| PATCH      | `/v1/elements/:id`        | Full replacement element definition                                           |
| DELETE     | `/v1/elements/:id`        | Requires scene/debug references removed                                       |
| GET / POST | `/v1/scenes`              | List / create scenes                                                          |
| PATCH      | `/v1/scenes/:id`          | Full replacement scene definition                                             |
| POST       | `/v1/scenes/:id/activate` | Select scene, reset scene timeline                                            |
| GET        | `/v1/show`                | Desired selection, timeline version, overrides                                |
| POST       | `/v1/show/stop`           | Stop scene and clear all overrides                                            |
| PUT        | `/v1/show/overrides`      | Replace override array; `[]` restores scene                                   |
| GET        | `/v1/events`              | Cookie-authenticated SSE only                                                 |

Device PATCH `config` is the complete editable object: `{hardware,mode,ddp,outputs}` without generated `deviceId` or `configVersion`. The API increments the version. PATCH element and scene bodies are complete resource definitions, including immutable IDs. All indexes are zero-based and `skippedPixels` is relative to the segment's start. Bounds and overlaps across all configured elements are checked transactionally.

An element segment may set `reverse: true` to assign its lowest logical index to its last usable physical pixel. Skipped indexes refer to the physical segment even when reversed. An omitted `reverse` field means ascending physical order.

Optional element `geometry: { "type": "circular", "columns": 20, "levels": 47 }` describes logical pixels arranged in evenly spaced columns around a circle. `columns * levels` must equal `pixelCount`. Logical index `column * levels + level` identifies a pixel, where level 0 is the base, increasing levels move upward, and columns increase clockwise from above. Column indexes wrap around the circle. Geometry is independent of the number of controllers and physical segments.

Example override:

```json
[{ "elementId": "ghost-1", "color": "#ff6600", "brightness": 0.25, "pixel": 4 }]
```

For a physical output use `{deviceId,outputIndex,color,brightness,pixel?}` instead. Exactly one target kind is required. Omit `pixel` to test all target pixels; skipped pixels are still forced black. Scene effects accept `solid`, `pulse`, `fade`, `chase`, `rainbow`, `flicker`, `gradient`, `spiral` and `snowfall`, a `targets` array and validated `params` including colors, duration, min/max brightness, width and seed.

`chase` and `rainbow` accept optional `direction: "clockwise" | "counterclockwise" | "up" | "down"`. Omit direction to retain the original logical-index effect. A directional chase uses `width` in columns or levels. `gradient` blends `color` at the base with `color2` at the top (default direction `up`, or `down` to reverse). `spiral` travels around the circle with `width` in columns, `turns` from 1 to 16 and default direction `clockwise` (or `counterclockwise`). `snowfall` gives each column a deterministic downward-moving flake, using `seed` for starting offsets and `width` for trail length in levels (default 1). Directional and new spatial effects require circular geometry on every target. Geometry cannot be removed while a scene references it through a spatial effect.

For `spiral`, optional `colors` contains 1–16 RGB hex colors in playback order. Without a palette, the effect uses `color` as before. A transition begins every `colorIntervalMs` (default 30000) and finishes at the base after `colorTransitionMs` (default 10000). Both values range from 50 to 3600000 ms, and the transition must fit within the interval. The palette repeats using elapsed scene time, independently of the ribbon's `durationMs` rotation period. `edgeFade` specifies the feathering distance on either side of each ribbon edge as a fraction of the band width (0–0.5, default 0.25). Set it to 0 for sharp edges.

`colorMode` defaults to `"transition"`, preserving the behavior above. With `"bands"`, each palette color occupies an equally spaced rotating ribbon. The `width` determines the bright portion of each color's sector, with any remaining pixels at `minBrightness` in that sector's color. When the band width reaches the sector width, adjacent colors fill the tree. A one-column-wide blend centered at each boundary interpolates between neighboring colors, including across the circular seam. This mode does not use the color transition timing or edge fade settings.

All effects accept optional `sparklePercent` (0–50, default 0). The renderer randomly selects approximately this percentage of logical pixels per frame, using the effect's maximum brightness for a white flash. Each selected pixel returns to its underlying animation on the next rendered frame. The 50% limit allows consecutive frames to use disjoint selections. Skipped physical pixels remain black.

For `rainbow`, optional `smoothRed: true` eases the green and blue channel ramps around pure red for installations where that transition appears abrupt. The other hue sectors retain their existing interpolation. The default is `false`.

SSE events:

| Event           | Data                                                                         |
| --------------- | ---------------------------------------------------------------------------- |
| `snapshot`      | `{devices,statuses,elements,scenes,show}`; initial and after stream recovery |
| `status`        | Current device diagnostics with `deviceId,lastSeen,address`                  |
| `device`        | Updated device configuration record                                          |
| `configuration` | Resource changed; refetch elements/scenes                                    |
| `show`          | Updated desired show document                                                |
| `health`        | `{deviceId,connectivity,health}` freshness transition                        |

The stream has periodic comment keepalives. Sessions are revalidated every five seconds; expiry/logout closes the stream. Browsers reconnect automatically and reconcile from a full snapshot. Slow consumers are disconnected to prevent unbounded buffers. The broadcaster caps simultaneous clients at 128 per API instance.

Heartbeat diagnostics are strongly validated in `packages/models/src/index.ts`. Firmware sends uptime seconds, heap/stack metrics, firmware/board/network/mode, IP, FPS, drop/incomplete counters, milliseconds since DDP, render microseconds, config version and optional bounded last error. The IP is deployment routing data and never an authentication factor.
