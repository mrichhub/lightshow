import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile, mkdtemp, rm } from "node:fs/promises"
import { tmpdir, networkInterfaces } from "node:os"
import { join } from "node:path"
import { lookup } from "node:dns/promises"
import dgram from "node:dgram"
import { Agent, fetch } from "undici"
import mqtt, { type MqttClient } from "mqtt"
import { MongoClient } from "mongodb"
import { Simulator } from "../../apps/esp-simulator/src/simulator.js"
import { encodeFrame } from "../../packages/ddp/src/index.js"
import { tokenHash } from "../../packages/models/src/security.js"
import type {
	DeviceConfig,
	Element,
	GeneralSettings,
	Scene,
} from "../../packages/models/src/index.js"
import { defaultGeneralSettings, generateCircularLayout } from "../../packages/models/src/index.js"

const enabled = process.env.LIGHTSHOW_INTEGRATION === "1"

async function until(check: () => boolean | Promise<boolean>, message: string, timeout = 15000) {
	const deadline = Date.now() + timeout

	while (Date.now() < deadline) {
		if (await check()) return

		await new Promise((r) => setTimeout(r, 100))
	}

	throw new Error(message)
}

test(
	"HTTPS enrollment → TLS MQTT configuration → heartbeat/SSE → scene/DDP → overrides → revocation",
	{ skip: !enabled, timeout: 90000 },
	async (t) => {
		const origin = process.env.PUBLIC_ORIGIN!
		const guestOrigin = process.env.GUEST_HTTP_ORIGIN || origin
		const httpsCA = await readFile(process.env.HTTPS_CA_FILE!, "utf8")
		const mqttCA = await readFile(process.env.MQTT_CA_FILE!, "utf8")
		const agent = new Agent({ connect: { ca: httpsCA, rejectUnauthorized: true } })
		const dir = await mkdtemp(join(tmpdir(), "lightshow-integration-"))
		let sim: Simulator | undefined
		let observer: MqttClient | undefined
		let cookie = ""
		const streamController = new AbortController()
		const mongo = new MongoClient(process.env.MONGO_URL!)

		await mongo.connect()

		const db = mongo.db()
		const suffix = Date.now().toString(36)
		const hardwareId = "test-" + suffix
		const elementId = "test-element-" + suffix
		const sceneId = "test-scene-" + suffix
		let deviceId = ""
		let adminId = ""
		let adminToken = ""
		let originalSettings: GeneralSettings | undefined
		const guestStreams: AbortController[] = []

		async function request(
			path: string,
			method = "GET",
			body?: unknown,
			auth: "cookie" | string = "cookie",
			extra: Record<string, string> = {},
			base = origin,
		) {
			const r = await fetch(base + "/v1" + path, {
				dispatcher: agent,
				method,
				headers: {
					...(auth === "cookie"
						? { cookie, origin }
						: { authorization: "Bearer " + auth }),
					...(body === undefined ? {} : { "content-type": "application/json" }),
					...extra,
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			})
			const data = (await r.json()) as Record<string, unknown>

			return { r, data }
		}

		t.after(async () => {
			streamController.abort()

			for (const stream of guestStreams) stream.abort()

			if (originalSettings)
				await request("/settings", "PUT", originalSettings).catch(() => {})

			await observer?.endAsync(true)
			await sim?.close()

			await Promise.all([
				db.collection("devices").deleteMany({ hardwareId }),
				db.collection("device_status").deleteMany({ deviceId }),
				db
					.collection("credentials")
					.deleteMany({ $or: [{ deviceId }, { hardwareId }, { id: adminId }] }),
				db.collection("elements").deleteOne({ id: elementId }),
				db.collection("scenes").deleteOne({ id: sceneId }),
			])

			await db
				.collection("shows")
				.updateOne(
					{ _id: "desired" as never },
					{ $set: { sceneId: null, overrides: [] }, $inc: { version: 1 } },
				)

			if (cookie) await request("/auth/logout", "POST").catch(() => {})

			await mongo.close()
			await agent.close()
			await rm(dir, { recursive: true, force: true })
		})

		await t.test(
			"administrator sessions, origin checks and administrative tokens",
			async () => {
				assert.equal((await request("/devices", "GET", undefined, "invalid")).r.status, 401)

				assert.equal(
					(
						await request("/auth/login", "POST", { password: "wrong" }, "cookie", {
							origin: "https://untrusted.invalid",
						})
					).r.status,
					403,
				)

				assert.equal(
					(await request("/auth/login", "POST", { password: "wrong" })).r.status,
					401,
				)

				const password = (await readFile("/run/admin-password", "utf8")).trim()
				const login = await request("/auth/login", "POST", { password })

				assert.equal(login.r.status, 200)

				const setCookie = login.r.headers.get("set-cookie")!

				assert.match(setCookie, /HttpOnly/i)
				assert.match(setCookie, /Secure/i)
				assert.match(setCookie, /SameSite=Strict/i)
				assert.match(setCookie, /Path=\//)
				cookie = setCookie.split(";")[0]!
				assert.equal((await request("/auth/session")).r.status, 200)

				assert.equal(
					(
						await request(
							"/auth/tokens",
							"POST",
							{ name: "integration", days: 1 },
							"cookie",
							{
								origin: "https://bad.invalid",
							},
						)
					).r.status,
					403,
				)

				const issued = await request("/auth/tokens", "POST", {
					name: "integration",
					days: 1,
				})

				adminId = issued.data.id as string
				adminToken = issued.data.token as string

				assert.equal(
					(await request("/devices", "GET", undefined, adminToken)).r.status,
					200,
				)
			},
		)

		let provisioning = ""

		await t.test(
			"hardware-bound, single-use enrollment and stable opaque device identity",
			async () => {
				const issued = await request("/enrollments", "POST", { hardwareId, minutes: 10 })

				assert.equal(issued.r.status, 200)
				provisioning = issued.data.token as string

				assert.equal(
					(
						await request(
							"/devices/init",
							"POST",
							{ hardwareId: "different", board: "esp32dev" },
							provisioning,
						)
					).r.status,
					403,
				)

				assert.equal(
					(
						await request(
							"/devices/init",
							"POST",
							{ hardwareId, board: "esp32dev" },
							adminToken,
						)
					).r.status,
					403,
				)

				sim = new Simulator({
					apiUrl: origin,
					hardwareId,
					provisioningToken: provisioning,
					stateFile: join(dir, "identity.json"),
					httpsCA,
					mqttCA,
					inspectPort: 4091,
					mqttUrl: process.env.MQTT_URL,
				})

				await sim.start()
				deviceId = sim.identity!.deviceId
				await until(() => sim!.mqttConnected, "Simulator did not authenticate to TLS MQTT")
				assert.match(deviceId, /^[A-Z0-9]{6}$/)
				assert.equal(Buffer.from(sim.identity!.token, "base64url").length, 32)

				assert.equal(
					(
						await request(
							"/devices/init",
							"POST",
							{ hardwareId, board: "esp32dev" },
							provisioning,
						)
					).r.status,
					409,
				)

				assert.equal(
					(await request("/devices/config", "GET", undefined, sim.identity!.token)).r
						.status,
					200,
				)

				assert.equal(
					(await request("/devices", "GET", undefined, sim.identity!.token)).r.status,
					401,
				)

				const credential = await db
					.collection("credentials")
					.findOne({ _id: tokenHash(sim.identity!.token) as never })

				assert.ok(credential)
				assert.equal(credential.token, undefined)

				await until(
					async () => !!(await db.collection("device_status").findOne({ deviceId })),
					"Heartbeat never persisted",
				)
			},
		)

		let config: DeviceConfig

		await t.test("shared SSE snapshot and incremental heartbeat updates", async () => {
			const response = await fetch(origin + "/v1/events", {
				dispatcher: agent,
				headers: { cookie },
				signal: streamController.signal,
			})

			assert.equal(response.status, 200)

			const reader = response.body!.getReader()
			let text = ""
			const readUntil = async (value: string) => {
				const deadline = Date.now() + 12000

				while (!text.includes(value) && Date.now() < deadline) {
					const part = await reader.read()

					text += new TextDecoder().decode(part.value)
				}

				assert.ok(text.includes(value), "Missing SSE event " + value)
			}

			await readUntil("event: snapshot")
			assert.ok(text.includes(deviceId))
			await readUntil("event: status")
			streamController.abort()
		})

		const self = Object.values(networkInterfaces())
			.flat()
			.find((i) => i?.family === "IPv4" && !i.internal)!.address

		await t.test(
			"configuration propagates over authenticated MQTT and invalid GPIOs are rejected",
			async () => {
				config = sim!.identity!.config

				const bad = { ...config, outputs: [{ ...config.outputs[0]!, gpio: 6 }] }
				const { deviceId: _, configVersion, ...badInput } = bad

				assert.equal(
					(
						await request("/devices/" + deviceId, "PATCH", {
							config: badInput,
							expectedVersion: configVersion,
						})
					).r.status,
					400,
				)

				const engine = (await lookup("show-engine", { family: 4 })).address
				const { deviceId: __, configVersion: v, ...input } = config

				input.ddp = { ...input.ddp, allowedSources: [engine, self] }

				const saved = await request("/devices/" + deviceId, "PATCH", {
					config: input,
					expectedVersion: v,
				})

				assert.equal(saved.r.status, 200)
				config = saved.data.config as DeviceConfig

				await until(
					() => sim!.identity!.config.configVersion === config.configVersion,
					"MQTT config notification not applied",
					3000,
				)

				assert.equal(
					(
						await request("/devices/" + deviceId, "PATCH", {
							config: input,
							expectedVersion: v,
						})
					).r.status,
					409,
				)

				observer = await mqtt.connectAsync(process.env.MQTT_URL!, {
					username: deviceId,
					password: sim!.identity!.mqtt.password,
					ca: mqttCA,
					rejectUnauthorized: true,
					clientId: "acl-test-" + suffix,
					protocolVersion: 5,
					reconnectPeriod: 0,
				})

				observer.on("error", () => {})

				await assert.rejects(() =>
					observer!.subscribeAsync("lightshow/devices/OTHER1/command", { qos: 1 }),
				)
			},
		)

		await t.test(
			"scene activation renders RGB frames and element/output overrides preserve black skipped LEDs",
			async () => {
				const element: Element = {
					id: elementId,
					name: "Integration element",
					pixelCount: 96,
					segments: [
						{
							deviceId,
							outputIndex: 0,
							startPixel: 0,
							physicalPixelCount: 100,
							elementStartPixel: 0,
							skippedPixels: [4, 20, 50, 88],
						},
					],
				}

				assert.equal((await request("/elements", "POST", element)).r.status, 200)

				assert.equal(
					(await request("/elements", "POST", { ...element, id: elementId + "-overlap" }))
						.r.status,
					400,
				)

				const scene: Scene = {
					id: sceneId,
					name: "Integration scene",
					effects: [
						{ type: "solid", targets: [elementId], params: { color: "#ff6600" } },
					],
				}

				assert.equal((await request("/scenes", "POST", scene)).r.status, 200)

				assert.equal(
					(await request("/scenes/" + sceneId + "/activate", "POST")).r.status,
					200,
				)

				await until(
					() => sim!.receiver!.frames > 2 && sim!.receiver!.pixels[0] === 255,
					"No scene DDP pixels received",
				)

				assert.deepEqual([...sim!.receiver!.pixels.subarray(0, 3)], [255, 102, 0])

				for (const p of [4, 20, 50, 88])
					assert.deepEqual(
						[...sim!.receiver!.pixels.subarray(p * 3, p * 3 + 3)],
						[0, 0, 0],
					)

				await request("/show/overrides", "PUT", [
					{ elementId, color: "#00ff00", brightness: 1, pixel: 4 },
				])

				await until(() => sim!.receiver!.pixels[16] === 255, "Element override not applied")

				await request("/show/overrides", "PUT", [
					{ deviceId, outputIndex: 0, color: "#ffffff", brightness: 1 },
				])

				await until(() => sim!.receiver!.pixels[2] === 255, "Output override not applied")
				assert.deepEqual([...sim!.receiver!.pixels.subarray(12, 15)], [0, 0, 0])
				await request("/show/overrides", "PUT", [])
			},
		)

		await t.test(
			"circular geometry, reversed segments and spatial scenes round-trip through API and DDP",
			async () => {
				const element: Element = {
					id: elementId,
					name: "Circular integration element",
					...generateCircularLayout(config, {
						outputIndex: 0,
						startPixel: 0,
						columns: 2,
						pixelsPerString: 50,
						skippedAtBase: 3,
						alternate: true,
						firstReversed: false,
					}),
				}
				const scene: Scene = {
					id: sceneId,
					name: "Circular integration scene",
					effects: [
						{
							type: "gradient",
							targets: [elementId],
							params: { color: "#ff0000", color2: "#0000ff" },
						},
					],
				}
				assert.equal((await request("/scenes/" + sceneId, "PATCH", scene)).r.status, 400)
				assert.equal(
					(
						await request("/elements/" + elementId, "PATCH", {
							...element,
							geometry: { ...element.geometry, levels: 48 },
						})
					).r.status,
					400,
				)
				const saved = await request("/elements/" + elementId, "PATCH", element)
				assert.equal(saved.r.status, 200)
				assert.deepEqual(saved.data.geometry, element.geometry)
				assert.deepEqual(saved.data.segments, element.segments)
				assert.equal((await request("/scenes/" + sceneId, "PATCH", scene)).r.status, 200)
				assert.equal(
					(
						await request("/elements/" + elementId, "PATCH", {
							...element,
							geometry: undefined,
						})
					).r.status,
					400,
				)
				assert.equal(
					(await request("/scenes/" + sceneId + "/activate", "POST")).r.status,
					200,
				)

				const rgb = (p: number) => [...sim!.receiver!.pixels.subarray(p * 3, p * 3 + 3)]

				await until(
					() =>
						rgb(3)[0] === 255 &&
						rgb(49)[2] === 255 &&
						rgb(50)[2] === 255 &&
						rgb(96)[0] === 255,
					"Spatial gradient did not map consistently across reversed strings",
				)

				for (const p of [0, 1, 2, 97, 98, 99]) assert.deepEqual(rgb(p), [0, 0, 0])

				const spiral: Scene = {
					...scene,
					effects: [
						{
							type: "spiral",
							targets: [elementId],
							params: {
								colors: ["#ff0000", "#0000ff"],
								colorIntervalMs: 30000,
								colorTransitionMs: 10000,
								edgeFade: 0.25,
							},
						},
					],
				}
				const before = await request("/show")
				const updated = await request("/scenes/" + sceneId, "PATCH", spiral)

				assert.equal(updated.r.status, 200)
				assert.deepEqual(updated.data, spiral)

				const list = await request("/scenes")
				const scenes = list.data as unknown as Scene[]

				assert.deepEqual(
					scenes.find((s) => s.id === sceneId),
					spiral,
				)
				assert.equal((await request("/show")).data.startedAt, before.data.startedAt)

				spiral.effects[0]!.params.colorTransitionMs = 31000
				assert.equal((await request("/scenes/" + sceneId, "PATCH", spiral)).r.status, 400)

				spiral.effects[0]!.params.colorMode = "bands"
				spiral.effects[0]!.params.sparklePercent = 10
				const bands = await request("/scenes/" + sceneId, "PATCH", spiral)

				assert.equal(bands.r.status, 200)
				assert.deepEqual(bands.data, spiral)

				const withBands = (await request("/scenes")).data as unknown as Scene[]

				assert.deepEqual(
					withBands.find((s) => s.id === sceneId),
					spiral,
				)

				await until(() => {
					let white = 0

					for (let p = 0; p < 100; p++)
						if (rgb(p).every((channel) => channel === 255)) white++

					return white >= 9 && white <= 10
				}, "Sparkle did not reach the mapped physical output")

				for (const p of [0, 1, 2, 97, 98, 99]) assert.deepEqual(rgb(p), [0, 0, 0])

				spiral.effects[0]!.params.sparklePercent = 51
				assert.equal((await request("/scenes/" + sceneId, "PATCH", spiral)).r.status, 400)
			},
		)

		await t.test(
			"optional HTTP listener serves guests and keeps administrative and device endpoints on HTTPS",
			async () => {
				const path = "/v1/guest/tree-drawing/session"
				const publicUrl = new URL(origin)
				const http = process.env.GUEST_HTTP_ORIGIN || `http://${publicUrl.hostname}`
				const page = await fetch(http, { dispatcher: agent, redirect: "manual" })

				if (guestOrigin === origin) {
					assert.equal(page.status, 308)
					assert.equal(page.headers.get("location"), origin + "/")
					await page.text()
					return
				}

				assert.equal(page.status, 200)
				assert.match(await page.text(), /<script type="module"/)

				const secureHome = await fetch(origin, { dispatcher: agent, redirect: "manual" })
				const plainAdmin = await fetch(http + "/admin", {
					dispatcher: agent,
					redirect: "manual",
				})

				assert.equal(secureHome.status, 302)
				assert.equal(secureHome.headers.get("location"), http)
				assert.equal(plainAdmin.status, 302)
				assert.equal(plainAdmin.headers.get("location"), origin + "/admin")
				await Promise.all([secureHome.text(), plainAdmin.text()])

				for (const route of ["/v1/auth/login", "/v1/settings", "/v1/devices/init"]) {
					const response = await fetch(http + route, {
						dispatcher: agent,
						method: "POST",
						redirect: "manual",
					})

					assert.equal(response.status, 404, route)
					await response.text()
				}

				for (const [base, other] of [
					[http, origin],
					[origin, http],
				] as const) {
					const response = await fetch(base + path, {
						dispatcher: agent,
						method: "POST",
						headers: {
							origin: other,
							"x-forwarded-proto": new URL(other).protocol.slice(0, -1),
						},
					})

					assert.equal(response.status, 403)
					assert.equal(
						((await response.json()) as { message: string }).message,
						"Origin must match the guest site",
					)
				}
			},
		)

		await t.test(
			"guest interaction modes, exclusive turns, drawing, disconnect and automatic scene restoration",
			async () => {
				const path = "/guest/tree-drawing"
				const settings = (await request("/settings")).data as GeneralSettings

				originalSettings = settings ?? defaultGeneralSettings
				const setMode = async (guestMode: GeneralSettings["guestMode"]) => {
					assert.equal(
						(await request("/settings", "PUT", { guestMode, treeElementId: elementId }))
							.r.status,
						200,
					)
				}
				const colors =
					["00ff00", "ff0000", "ffff00", "0000ff"].join("") + "00ff00".repeat(90)
				const rgb = (pixel: number) => [
					...sim!.receiver!.pixels.subarray(pixel * 3, pixel * 3 + 3),
				]
				const start = async () => {
					const controller = new AbortController()

					guestStreams.push(controller)

					const response = await fetch(guestOrigin + "/v1" + path + "/session", {
						dispatcher: agent,
						method: "POST",
						headers: { origin: guestOrigin },
						signal: controller.signal,
					})

					assert.equal(response.status, 200)
					assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/)

					const reader = response.body!.getReader()
					const decoder = new TextDecoder()
					let buffer = ""
					const next = async (event: string) => {
						while (true) {
							const end = buffer.indexOf("\n\n")

							if (end < 0) {
								const part = await reader.read()

								assert.equal(
									part.done,
									false,
									`Guest stream closed before ${event}`,
								)
								buffer += decoder.decode(part.value, { stream: true })
								continue
							}

							const block = buffer.slice(0, end)

							buffer = buffer.slice(end + 2)

							if (block.startsWith(`event: ${event}\n`))
								return JSON.parse(block.split("\ndata: ")[1]!)
						}
					}
					const session = await next("session")

					assert.deepEqual(session.geometry, { type: "circular", columns: 2, levels: 47 })

					return { controller, token: session.token as string, next }
				}
				const guest = (token: string, route: string, method: string, body?: unknown) =>
					request(path + route, method, body, token, { origin: guestOrigin }, guestOrigin)

				try {
					const scene: Scene = {
						id: sceneId,
						name: "Guest test",
						effects: [
							{ type: "solid", targets: [elementId], params: { color: "#ff0000" } },
						],
					}

					assert.equal(
						(await request("/scenes/" + sceneId, "PATCH", scene)).r.status,
						200,
					)
					await setMode("off")
					const disabled = await guest("", "/session", "POST")

					assert.equal(disabled.r.status, 403)
					assert.equal(disabled.data.message, "Guest play is turned off right now.")
					assert.equal(
						(
							await request(path + "/session", "POST", undefined, "cookie", {
								origin: "https://wrong.invalid",
							})
						).r.status,
						403,
					)
					await until(
						() => rgb(3)[0] === 255 && rgb(3)[1] === 0,
						"Off did not render the scene",
					)

					await setMode("on")
					await until(
						() => sim!.receiver!.pixels.every((p) => p === 0),
						"On did not blank the guest tree",
					)

					await setMode("auto")
					await until(() => rgb(3)[0] === 255, "Auto did not resume the scene")

					const first = await start()

					assert.deepEqual(await first.next("turn"), { status: "drawing" })

					const second = await start()

					assert.deepEqual(await second.next("turn"), { status: "waiting", position: 1 })
					assert.equal(
						(await guest(second.token, "/drawing", "PUT", { colors })).r.status,
						409,
					)
					assert.equal(
						(await guest(first.token, "/drawing", "PUT", { colors: "00ff00" })).r
							.status,
						400,
					)
					assert.equal(
						(await request("/devices", "GET", undefined, first.token)).r.status,
						401,
					)
					assert.equal(
						(await guest(first.token, "/drawing", "PUT", { colors })).r.status,
						200,
					)
					await until(
						() => rgb(3)[1] === 255 && rgb(50)[1] === 255,
						"Guest colors did not reach the simulator",
					)
					assert.deepEqual(rgb(3), [0, 255, 0])
					assert.deepEqual(rgb(4), [255, 0, 0])
					assert.deepEqual(rgb(5), [255, 255, 0])
					assert.deepEqual(rgb(6), [0, 0, 255])
					assert.deepEqual(rgb(0), [0, 0, 0])
					assert.deepEqual(rgb(99), [0, 0, 0])

					assert.equal((await guest(first.token, "/session", "DELETE")).r.status, 200)
					assert.deepEqual(await second.next("turn"), { status: "drawing" })
					await until(
						() => rgb(3).every((p) => p === 0),
						"New turn did not start with a clean tree",
					)
					assert.equal(
						(await guest(first.token, "/drawing", "PUT", { colors })).r.status,
						401,
					)

					const third = await start()

					assert.deepEqual(await third.next("turn"), { status: "waiting", position: 1 })
					second.controller.abort()
					assert.deepEqual(await third.next("turn"), { status: "drawing" })
					assert.equal(
						(await guest(third.token, "/drawing", "PUT", { colors })).r.status,
						200,
					)
					await until(() => rgb(3)[1] === 255, "The promoted guest could not paint")
					third.controller.abort()
					await until(
						() => rgb(3)[0] === 255 && rgb(3)[1] === 0,
						"Auto did not restore the scene after disconnect",
						5000,
					)

					const fourth = await start()

					assert.deepEqual(await fourth.next("turn"), { status: "drawing" })
					await setMode("off")
					assert.match((await fourth.next("ended")).message, /taking a break/)
					assert.equal((await guest(fourth.token, "/heartbeat", "POST")).r.status, 401)
				} finally {
					for (const stream of guestStreams) stream.abort()
					await request("/settings", "PUT", originalSettings)
				}
			},
		)

		await t.test(
			"mode changes apply without reflashing; listening times out after five seconds",
			async () => {
				const update = async (
					mode: "local" | "listening",
					sources = config.ddp.allowedSources,
				) => {
					const { deviceId: _, configVersion, ...input } = config

					input.mode = mode
					input.ddp = { ...input.ddp, allowedSources: sources }

					const result = await request("/devices/" + deviceId, "PATCH", {
						config: input,
						expectedVersion: configVersion,
					})

					assert.equal(result.r.status, 200)
					config = result.data.config as DeviceConfig

					await until(
						() => sim!.identity!.config.configVersion === config.configVersion,
						"Mode not applied",
					)
				}

				await update("local")

				await until(
					() => sim!.receiver!.pixels.some((p) => p !== 0),
					"Local renderer stayed black",
				)

				await update("listening", [self])

				const udp = dgram.createSocket("udp4")

				try {
					for (const packet of encodeFrame(Buffer.alloc(300, 123)))
						await new Promise<void>((resolve, reject) =>
							udp.send(packet, config.ddp.port, self, (e) =>
								e ? reject(e) : resolve(),
							),
						)

					await until(
						() => sim!.receiver!.pixels[0] === 123,
						"Direct DDP packet not accepted",
					)

					await until(
						() => sim!.receiver!.pixels.every((p) => p === 0),
						"Five-second DDP blackout missing",
						6500,
					)
				} finally {
					udp.close()
				}
			},
		)

		await t.test("SSE emits an offline transition without a new heartbeat", async () => {
			const controller = new AbortController()
			const timeout = setTimeout(() => controller.abort(), 10000)

			try {
				const response = await fetch(origin + "/v1/events", {
					dispatcher: agent,
					headers: { cookie },
					signal: controller.signal,
				})
				const reader = response.body!.getReader()

				await db
					.collection("device_status")
					.updateOne(
						{ deviceId },
						{ $set: { lastSeen: new Date(Date.now() - 30000).toISOString() } },
					)

				let output = ""

				while (!output.includes('"connectivity":"offline"')) {
					const data = await reader.read()

					if (data.done) break

					output += new TextDecoder().decode(data.value)
				}

				assert.ok(output.includes("event: health"))
				assert.ok(output.includes('"connectivity":"offline"'))
			} finally {
				clearTimeout(timeout)
				controller.abort()
			}
		})

		await t.test(
			"saved Bearer identity survives reboot and an offline DDP port change",
			async () => {
				const options = sim!.options

				await sim!.close()

				const { deviceId: _, configVersion, ...input } = config

				input.ddp = { ...input.ddp, port: 44048 }

				const saved = await request("/devices/" + deviceId, "PATCH", {
					config: input,
					expectedVersion: configVersion,
				})

				assert.equal(saved.r.status, 200)
				config = saved.data.config as DeviceConfig
				sim = new Simulator(options)
				await sim.start()
				await until(() => sim!.mqttConnected, "Reboot did not recover MQTT credentials")
				assert.equal(sim.identity!.deviceId, deviceId)
				assert.equal(sim.identity!.config.ddp.port, 44048)

				const udp = dgram.createSocket("udp4")

				try {
					for (const packet of encodeFrame(Buffer.alloc(300, 55)))
						await new Promise<void>((resolve, reject) =>
							udp.send(packet, 44048, self, (e) => (e ? reject(e) : resolve())),
						)

					await until(
						() => sim!.receiver!.pixels[0] === 55,
						"Restarted receiver did not bind the new port",
					)
				} finally {
					udp.close()
				}
			},
		)

		await t.test(
			"revocation rejects device, administrator token and logged-out session",
			async () => {
				assert.equal(
					(await request("/devices/" + deviceId + "/revoke", "POST")).r.status,
					200,
				)

				assert.equal(
					(await request("/devices/config", "GET", undefined, sim!.identity!.token)).r
						.status,
					401,
				)

				await request("/auth/tokens/" + adminId, "DELETE")

				assert.equal(
					(await request("/devices", "GET", undefined, adminToken)).r.status,
					401,
				)

				await request("/auth/logout", "POST")
				assert.equal((await request("/auth/session")).r.status, 401)
				cookie = ""
			},
		)
	},
)
