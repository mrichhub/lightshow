import { test } from "node:test"
import assert from "node:assert/strict"
import { ExclusiveGuestQueue } from "../apps/api/src/guest.js"
import { Renderer } from "../apps/show-engine/src/renderer.js"
import {
	defaultConfig,
	type Element,
	type GeneralSettings,
	type GuestDrawing,
	type Scene,
} from "../packages/models/src/index.js"
import { tokenHash } from "../packages/models/src/security.js"

function connection() {
	const events: { event: string; data: unknown }[] = []
	let closed = false

	return {
		events,
		get closed() {
			return closed
		},
		send(event: string, data: unknown) {
			events.push({ event, data })
		},
		close() {
			closed = true
		},
	}
}

test("exclusive guest turns use scoped tokens, FIFO promotion, and heartbeat expiry", () => {
	let changes = 0
	const queue = new ExclusiveGuestQueue(() => {
		changes++
	})
	const one = connection()
	const two = connection()
	const three = connection()
	const first = queue.join(one, {})
	const second = queue.join(two, {})
	const third = queue.join(three, {})

	assert.equal(first, tokenHash((one.events[0]!.data as { token: string }).token))
	assert.equal(queue.active, queue.require(first))
	assert.deepEqual(two.events.at(-1)?.data, { status: "waiting", position: 1 })
	assert.deepEqual(three.events.at(-1)?.data, { status: "waiting", position: 2 })
	assert.equal(changes, 1)

	queue.remove(second)
	assert.ok(two.closed)
	assert.deepEqual(three.events.at(-1)?.data, { status: "waiting", position: 1 })
	assert.throws(() => queue.require(second), /turn has ended/)

	const now = Date.now()

	queue.require(third).lastSeen = now
	queue.require(first).lastSeen = now - 15000
	queue.expire(now)
	assert.ok(one.closed)
	assert.equal(queue.active, queue.require(third))
	assert.deepEqual(three.events.at(-1)?.data, { status: "drawing" })
	assert.equal(changes, 2)

	queue.clear("Guest play disabled")
	assert.ok(three.closed)
	assert.equal(queue.active, undefined)
	assert.equal(changes, 3)
	assert.deepEqual(three.events.at(-1), {
		event: "ended",
		data: { message: "Guest play disabled" },
	})
})

test("guest drawing honors mode, logical geometry, cross-device mapping, skipped pixels, and lease expiry", () => {
	const first = defaultConfig("ABC123", "esp32dev")
	const second = defaultConfig("DEF456", "esp32dev")
	const geometry = { type: "circular", columns: 2, levels: 2 } as const
	const tree: Element = {
		id: "tree",
		name: "Tree",
		pixelCount: 4,
		geometry,
		segments: [
			{
				deviceId: first.deviceId,
				outputIndex: 0,
				startPixel: 0,
				physicalPixelCount: 3,
				elementStartPixel: 0,
				skippedPixels: [1],
			},
			{
				deviceId: second.deviceId,
				outputIndex: 0,
				startPixel: 0,
				physicalPixelCount: 2,
				elementStartPixel: 2,
				skippedPixels: [],
				reverse: true,
			},
		],
	}
	const other: Element = {
		id: "other",
		name: "Other",
		pixelCount: 1,
		segments: [
			{
				deviceId: first.deviceId,
				outputIndex: 0,
				startPixel: 3,
				physicalPixelCount: 1,
				elementStartPixel: 0,
				skippedPixels: [],
			},
		],
	}
	const scene: Scene = {
		id: "scene",
		name: "Scene",
		effects: [{ type: "solid", targets: ["tree", "other"], params: { color: "#ff0000" } }],
	}
	const drawing: GuestDrawing = {
		elementId: "tree",
		geometry,
		colors: "00ff000000ffffff00ff00ff",
		expiresAt: Date.now() + 8000,
	}
	const make = (guestMode: GeneralSettings["guestMode"]) =>
		new Renderer([first, second], [tree, other], scene, [], {
			guestMode,
			treeElementId: tree.id,
		})
	const pixels = (renderer: Renderer, deviceId = first.deviceId) => [
		...renderer
			.frame(0)
			.get(deviceId)!
			.subarray(0, deviceId === first.deviceId ? 12 : 6),
	]
	const animated = [255, 0, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0]
	const blank = [0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0]
	const painted = [0, 255, 0, 0, 0, 0, 0, 0, 255, 255, 0, 0]
	const auto = make("auto")
	const on = make("on")
	const off = make("off")

	assert.deepEqual(pixels(auto), animated)
	assert.deepEqual(pixels(on), blank)
	assert.deepEqual(pixels(off), animated)

	for (const renderer of [auto, on]) {
		renderer.setGuestDrawing({ ...drawing, colors: undefined })
		assert.deepEqual(pixels(renderer), blank)
		renderer.setGuestDrawing(drawing)
		assert.deepEqual(pixels(renderer), painted)
		assert.deepEqual(pixels(renderer, second.deviceId), [255, 0, 255, 255, 255, 0])
	}

	off.setGuestDrawing(drawing)
	assert.deepEqual(pixels(off), animated)
	auto.setGuestDrawing({ ...drawing, expiresAt: Date.now() - 1 })
	assert.deepEqual(pixels(auto), animated)
	auto.setGuestDrawing({ ...drawing, geometry: { ...geometry, levels: 3 } })
	assert.deepEqual(pixels(auto), animated)
	auto.setGuestDrawing(null)
	on.setGuestDrawing(null)
	assert.deepEqual(pixels(auto), animated)
	assert.deepEqual(pixels(on), blank)
})
