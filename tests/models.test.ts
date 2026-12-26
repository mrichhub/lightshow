import { test } from "node:test"
import assert from "node:assert/strict"
import { Value } from "@sinclair/typebox/value"
import {
	compileMappings,
	generateCircularLayout,
	defaultConfig,
	validateConfig,
	classifyHealth,
	EffectSchema,
	validateEffectParams,
	type Effect,
	type Element,
	type DeviceStatus,
} from "../packages/models/src/index.js"
import {
	generateDeviceId,
	uniqueDeviceId,
	token,
	tokenHash,
} from "../packages/models/src/security.js"

test("device identities have six recognizable characters and collision retries", async () => {
	const ids = new Set(Array.from({ length: 1000 }, generateDeviceId))

	for (const id of ids) assert.match(id, /^[A-Z0-9]{6}$/)

	let calls = 0

	assert.match(await uniqueDeviceId(async () => ++calls < 3), /^[A-Z0-9]{6}$/)
	assert.equal(calls, 3)
	await assert.rejects(() => uniqueDeviceId(async () => true))

	const candidates = ["AAAAAA", "AAAAAA", "BBBBBB"]

	assert.equal(
		await uniqueDeviceId(
			async (id) => id === "AAAAAA",
			() => candidates.shift()!,
		),
		"BBBBBB",
	)

	assert.equal(Buffer.from(token(), "base64url").length, 32)
	assert.equal(tokenHash("same"), tokenHash("same"))
	assert.notEqual(tokenHash(token()), tokenHash(token()))
})

test("board pin restrictions, duplicate pins and pixel limits", () => {
	const d = defaultConfig("ABC123", "wt32-eth01")

	validateConfig(d)
	d.outputs[0]!.gpio = 23
	assert.throws(() => validateConfig(d), /GPIO/)
	d.outputs[0]!.gpio = 4
	d.outputs.push({ ...d.outputs[0]!, id: 1 })
	assert.throws(() => validateConfig(d), /Duplicate/)
})

test("skips preserve logical indexing, black reservations and cross-device segments", () => {
	const a = defaultConfig("ABC123", "esp32dev")
	const b = defaultConfig("DEF456", "esp32dev")

	a.outputs[0]!.pixelCount = 200

	const e: Element = {
		id: "ghost",
		name: "Ghost",
		pixelCount: 196,
		segments: [
			{
				deviceId: a.deviceId,
				outputIndex: 0,
				startPixel: 0,
				physicalPixelCount: 200,
				elementStartPixel: 0,
				skippedPixels: [4, 20, 102, 188],
			},
		],
	}
	const c = compileMappings([a], [e])

	assert.deepEqual(
		c.mappings[0]!.links.find((l) => l.physical === 5),
		{ physical: 5, logical: 4 },
	)

	assert.deepEqual(
		c.mappings[0]!.links.find((l) => l.physical === 25),
		{ physical: 25, logical: 23 },
	)

	assert.deepEqual(c.skipped.get(a.deviceId), [4, 20, 102, 188])
	e.pixelCount = 198

	e.segments.push({
		deviceId: b.deviceId,
		outputIndex: 0,
		startPixel: 0,
		physicalPixelCount: 2,
		elementStartPixel: 196,
		skippedPixels: [],
	})

	assert.equal(compileMappings([a, b], [e]).mappings.length, 2)
	assert.throws(() => compileMappings([a, b], [e, { ...e, id: "overlap" }]), /overlap/)
	e.segments[0]!.skippedPixels = [4, 4]
	assert.throws(() => compileMappings([a, b], [e]))
	e.segments[0]!.skippedPixels = [201]
	assert.throws(() => compileMappings([a, b], [e]))
})

test("reversed segments preserve logical range, physical skips and output offsets", () => {
	const a = defaultConfig("ABC123", "esp32dev")
	a.outputs.push({ ...a.outputs[0]!, id: 1, gpio: 13 })
	const e: Element = {
		id: "tree",
		name: "Tree",
		pixelCount: 6,
		segments: [
			{
				deviceId: a.deviceId,
				outputIndex: 0,
				startPixel: 10,
				physicalPixelCount: 4,
				elementStartPixel: 0,
				skippedPixels: [0],
			},
			{
				deviceId: a.deviceId,
				outputIndex: 1,
				startPixel: 5,
				physicalPixelCount: 5,
				elementStartPixel: 3,
				skippedPixels: [1, 4],
				reverse: true,
			},
		],
	}

	const compiled = compileMappings([a], [e])

	assert.deepEqual(compiled.mappings[0]!.links, [
		{ physical: 11, logical: 0 },
		{ physical: 12, logical: 1 },
		{ physical: 13, logical: 2 },
	])
	assert.deepEqual(compiled.mappings[1]!.links, [
		{ physical: 105, logical: 5 },
		{ physical: 107, logical: 4 },
		{ physical: 108, logical: 3 },
	])
	assert.deepEqual(compiled.skipped.get(a.deviceId), [10, 106, 109])

	e.segments[1]!.elementStartPixel = 2
	assert.throws(() => compileMappings([a], [e]), /Logical overlap/)
	e.segments[1]!.elementStartPixel = 4
	assert.throws(() => compileMappings([a], [e]), /Logical overlap or boundary/)
})

test("circular tree layout generates twenty consistently oriented strings and sixty skips", () => {
	const d = defaultConfig("ABC123", "wt32-eth01")
	d.outputs[0]!.pixelCount = 1000
	const input = {
		outputIndex: 0,
		startPixel: 0,
		columns: 20,
		pixelsPerString: 50,
		skippedAtBase: 3,
		alternate: true,
		firstReversed: false,
	}
	const layout = generateCircularLayout(d, input)
	const e: Element = { id: "tree", name: "Christmas Tree", ...layout }
	const compiled = compileMappings([d], [e])

	assert.deepEqual(layout.geometry, { type: "circular", columns: 20, levels: 47 })
	assert.equal(layout.pixelCount, 940)
	assert.equal(compiled.skipped.get(d.deviceId)!.length, 60)

	for (let column = 0; column < 20; column++) {
		const base = column * 50
		const logical = column * 47
		const reversed = column % 2 === 1
		const mapping = compiled.mappings[column]!.links

		assert.equal(mapping.length, 47)
		assert.equal(
			mapping.find((link) => link.logical === logical)!.physical,
			base + (reversed ? 46 : 3),
		)
		assert.equal(
			mapping.find((link) => link.logical === logical + 46)!.physical,
			base + (reversed ? 0 : 49),
		)
		assert.deepEqual(
			layout.segments[column]!.skippedPixels,
			reversed ? [47, 48, 49] : [0, 1, 2],
		)
	}

	assert.throws(() => generateCircularLayout(d, { ...input, startPixel: 1 }), /range/)
	assert.throws(() => generateCircularLayout(d, { ...input, skippedAtBase: 50 }), /usable/)
	assert.throws(() => generateCircularLayout(d, { ...input, columns: 21 }), /range/)
	assert.throws(
		() => compileMappings([d], [{ ...e, geometry: { ...layout.geometry, levels: 48 } }]),
		/Geometry dimensions/,
	)

	const reversed = generateCircularLayout(d, { ...input, firstReversed: true, alternate: false })
	assert.ok(reversed.segments.every((s) => s.reverse && s.skippedPixels[0] === 47))
})

test("heartbeat freshness and operational health are independent", () => {
	const now = Date.now()
	const s = {
		lastSeen: new Date(now - 9000).toISOString(),
		freeHeap: 100000,
		network: { connected: true },
	} as DeviceStatus

	assert.deepEqual(classifyHealth(s, now), { connectivity: "online", health: "healthy" })
	assert.equal(classifyHealth(s, now + 2000).connectivity, "warning")
	assert.equal(classifyHealth(s, now + 12000).connectivity, "offline")
	s.lastError = "output stalled"
	assert.equal(classifyHealth(s, now).health, "warning")
})

test("spiral palette, edge fade and transition timing are validated", () => {
	const effect: Effect = {
		type: "spiral",
		targets: ["tree"],
		params: { color: "#ff0000" },
	}

	assert.ok(Value.Check(EffectSchema, effect))
	validateEffectParams(effect)

	effect.params = {
		colors: ["#ff0000", "#0000ff"],
		colorIntervalMs: 30000,
		colorTransitionMs: 10000,
		edgeFade: 0.25,
	}

	assert.ok(Value.Check(EffectSchema, effect))
	validateEffectParams(effect)

	for (const patch of [
		{ colors: [] },
		{ colors: ["blue"] },
		{ colors: Array(17).fill("#ff0000") },
		{ colorMode: "unknown" },
		{ colorIntervalMs: 0 },
		{ colorTransitionMs: 0 },
		{ edgeFade: -0.1 },
		{ edgeFade: 0.6 },
	])
		assert.ok(!Value.Check(EffectSchema, { ...effect, params: { ...effect.params, ...patch } }))

	effect.params.colorIntervalMs = 5000
	assert.throws(() => validateEffectParams(effect), /cannot exceed/)

	effect.params.colorMode = "bands"
	assert.ok(Value.Check(EffectSchema, effect))
	validateEffectParams(effect)

	effect.params.colorMode = "transition"
	assert.throws(() => validateEffectParams(effect), /cannot exceed/)
})

test("sparkle percentage is optional and supports only disjoint-frame densities", () => {
	const effect: Effect = { type: "solid", targets: ["tree"], params: {} }

	assert.ok(Value.Check(EffectSchema, effect))

	for (const sparklePercent of [0, 0.1, 1, 50]) {
		effect.params.sparklePercent = sparklePercent
		assert.ok(Value.Check(EffectSchema, effect))
	}

	for (const sparklePercent of [-1, 50.1, 100, NaN]) {
		effect.params.sparklePercent = sparklePercent
		assert.ok(!Value.Check(EffectSchema, effect))
	}
})

test("comet count is optional and bounded to whole flights", () => {
	for (const cometCount of [undefined, 0, 1, 1.5, 256, 257]) {
		const effect = { type: "cometRain", targets: ["tree"], params: { cometCount } }

		assert.equal(
			Value.Check(EffectSchema, effect),
			cometCount === undefined || cometCount === 1 || cometCount === 256,
		)
	}
})

test("white comet heads accept one through fifteen whole pixels", () => {
	for (const headLength of [0, 1, 2.5, 7, 15, 16]) {
		const effect = { type: "cometRain", targets: ["tree"], params: { headLength } }

		assert.equal(Value.Check(EffectSchema, effect), [1, 7, 15].includes(headLength))
	}
})
