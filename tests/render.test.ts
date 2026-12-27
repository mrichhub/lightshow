import { test } from "node:test"
import assert from "node:assert/strict"
import { Renderer } from "../apps/show-engine/src/renderer.js"
import {
	defaultConfig,
	generateCircularLayout,
	type Element,
	type Scene,
	type Effect,
} from "../packages/models/src/index.js"
import { compileEffect } from "../packages/effects/src/index.js"

test("one composition maps cross-device effects, overrides and black skips", () => {
	const a = defaultConfig("ABC123", "esp32dev")
	const b = defaultConfig("DEF456", "esp32dev")
	const element: Element = {
		id: "ghost",
		name: "Ghost",
		pixelCount: 4,
		segments: [
			{
				deviceId: a.deviceId,
				outputIndex: 0,
				startPixel: 0,
				physicalPixelCount: 3,
				elementStartPixel: 0,
				skippedPixels: [1],
			},
			{
				deviceId: b.deviceId,
				outputIndex: 0,
				startPixel: 0,
				physicalPixelCount: 2,
				elementStartPixel: 2,
				skippedPixels: [],
			},
		],
	}
	const scene: Scene = {
		id: "scene",
		name: "Scene",
		effects: [{ type: "solid", targets: ["ghost"], params: { color: "#ff0000" } }],
	}
	const renderer = new Renderer([a, b], [element], scene, [
		{ elementId: "ghost", pixel: 2, color: "#00ff00", brightness: 1 },
		{ deviceId: a.deviceId, outputIndex: 0, color: "#0000ff", brightness: 1 },
	])
	const result = renderer.frame(0)

	assert.deepEqual([...result.get(a.deviceId)!.subarray(0, 9)], [0, 0, 255, 0, 0, 0, 0, 0, 255])
	assert.deepEqual([...result.get(b.deviceId)!.subarray(0, 6)], [0, 255, 0, 255, 0, 0])
	assert.equal(renderer.frame(25), result)

	scene.effects[0]!.params.sparklePercent = 50
	const sparkling = new Renderer([a, b], [element], scene, [
		{ elementId: "ghost", pixel: 2, color: "#00ff00", brightness: 1 },
	])

	for (let frame = 0; frame < 4; frame++) {
		const output = sparkling.frame(frame * 25, frame)

		assert.deepEqual([...output.get(a.deviceId)!.subarray(3, 6)], [0, 0, 0])
		assert.deepEqual([...output.get(b.deviceId)!.subarray(0, 3)], [0, 255, 0])
	}
})

test("all six effects produce bounded RGB pixels and deterministic flicker", () => {
	for (const type of ["solid", "pulse", "fade", "chase", "rainbow", "flicker"] as const) {
		const render = compileEffect({
			type,
			targets: ["ghost"],
			params: { color: "#ff6600", color2: "#0000ff", seed: 12 },
		})
		const a = new Uint8Array(120)
		const b = new Uint8Array(120)

		render(a, 1000)
		render(b, 1000)
		assert.deepEqual(a, b)
		assert.ok(a.some((v) => v > 0))
	}

	const pulse = compileEffect({
		type: "pulse",
		targets: ["x"],
		params: { color: "#ffffff", minBrightness: 0, maxBrightness: 1, durationMs: 1000 },
	})
	const a = new Uint8Array(3)

	pulse(a, 0)
	assert.deepEqual([...a], [0, 0, 0])
	pulse(a, 500)
	assert.deepEqual([...a], [255, 255, 255])
})

test("rainbow smoothing eases both sides of red and preserves other hue sectors", () => {
	const params = { durationMs: 6000 }
	const render = compileEffect({ type: "rainbow", targets: ["tree"], params })
	const smooth = compileEffect({
		type: "rainbow",
		targets: ["tree"],
		params: { ...params, smoothRed: true },
	})
	const pixel = new Uint8Array(3)
	const rgb = (effect: ReturnType<typeof compileEffect>, time: number) => {
		effect(pixel, time)
		return [...pixel]
	}

	assert.deepEqual(rgb(smooth, 0), [255, 0, 0])
	assert.deepEqual(rgb(smooth, 5900), [255, 0, 5])
	assert.deepEqual(rgb(smooth, 6000), [255, 0, 0])
	assert.deepEqual(rgb(smooth, 6100), [255, 5, 0])
	assert.deepEqual(rgb(render, 5900), [255, 0, 26])
	assert.deepEqual(rgb(render, 6100), [255, 25, 0])

	for (let t = 1000; t <= 5000; t += 25) assert.deepEqual(rgb(smooth, t), rgb(render, t))

	const geometry = { type: "circular", columns: 2, levels: 2 } as const
	const spatial = compileEffect(
		{
			type: "rainbow",
			targets: ["tree"],
			params: { ...params, direction: "clockwise", smoothRed: true },
		},
		geometry,
	)
	const pixels = new Uint8Array(12)
	spatial(pixels, 100)
	assert.deepEqual([...pixels.subarray(0, 6)], [255, 0, 5, 255, 0, 5])
})

test("tree bands illuminate the same height around all strings and rotate clockwise", () => {
	const d = defaultConfig("ABC123", "wt32-eth01")
	d.outputs[0]!.pixelCount = 1000
	const e: Element = {
		id: "tree",
		name: "Christmas Tree",
		...generateCircularLayout(d, {
			outputIndex: 0,
			startPixel: 0,
			columns: 20,
			pixelsPerString: 50,
			skippedAtBase: 3,
			alternate: true,
			firstReversed: false,
		}),
	}
	const effect: Effect = {
		type: "chase",
		targets: [e.id],
		params: { color: "#ff0000", minBrightness: 0, durationMs: 4700, width: 1, direction: "up" },
	}
	const scene: Scene = { id: "test", name: "Test", effects: [effect] }
	const redPixels = (buffer: Buffer) =>
		Array.from({ length: buffer.length / 3 }, (_, i) => i).filter((i) => buffer[i * 3] === 255)
	const atHeight = (level: number) =>
		Array.from(
			{ length: 20 },
			(_, column) => column * 50 + (column % 2 ? 46 - level : 3 + level),
		)
	const renderer = new Renderer([d], [e], scene)

	assert.deepEqual(redPixels(renderer.frame(0).get(d.deviceId)!), atHeight(0))
	assert.deepEqual(redPixels(renderer.frame(2300).get(d.deviceId)!), atHeight(23))
	assert.deepEqual(redPixels(renderer.frame(4600).get(d.deviceId)!), atHeight(46))

	effect.params.direction = "down"
	const descending = new Renderer([d], [e], scene)
	assert.deepEqual(redPixels(descending.frame(0).get(d.deviceId)!), atHeight(46))

	effect.params.durationMs = 2000
	effect.params.direction = "clockwise"
	const rotating = new Renderer([d], [e], scene)
	assert.deepEqual(
		redPixels(rotating.frame(0).get(d.deviceId)!),
		Array.from({ length: 47 }, (_, i) => i + 3),
	)
	assert.deepEqual(
		redPixels(rotating.frame(100).get(d.deviceId)!),
		Array.from({ length: 47 }, (_, i) => i + 50),
	)
	assert.deepEqual(
		redPixels(rotating.frame(2000).get(d.deviceId)!),
		Array.from({ length: 47 }, (_, i) => i + 3),
	)

	effect.params.direction = "counterclockwise"
	const counter = new Renderer([d], [e], scene)
	assert.deepEqual(
		redPixels(counter.frame(0).get(d.deviceId)!),
		Array.from({ length: 47 }, (_, i) => i + 950),
	)
	assert.deepEqual(
		redPixels(counter.frame(100).get(d.deviceId)!),
		Array.from({ length: 47 }, (_, i) => i + 903),
	)
})

test("spatial gradient, rainbow, spiral and snowfall render in logical coordinates", () => {
	const geometry = { type: "circular", columns: 4, levels: 5 } as const
	const pixels = new Uint8Array(60)
	const effect: Effect = {
		type: "gradient",
		targets: ["tree"],
		params: { color: "#ff0000", color2: "#0000ff" },
	}
	const rgb = (column: number, level: number) => [
		...pixels.subarray((column * 5 + level) * 3, (column * 5 + level) * 3 + 3),
	]

	compileEffect(effect, geometry)(pixels, 0)

	for (let column = 0; column < 4; column++) {
		assert.deepEqual(rgb(column, 0), [255, 0, 0])
		assert.deepEqual(rgb(column, 2), [128, 0, 128])
		assert.deepEqual(rgb(column, 4), [0, 0, 255])
	}

	const rainbow = compileEffect(
		{ ...effect, type: "rainbow", params: { direction: "clockwise", durationMs: 4000 } },
		geometry,
	)
	rainbow(pixels, 0)
	const initial = rgb(0, 0)
	assert.deepEqual(rgb(0, 4), initial)
	rainbow(pixels, 1000)
	assert.deepEqual(rgb(1, 0), initial)

	const spiral = compileEffect(
		{
			...effect,
			type: "spiral",
			params: { color: "#ffffff", minBrightness: 0, width: 1, durationMs: 4000, edgeFade: 0 },
		},
		geometry,
	)
	spiral(pixels, 0)
	for (let level = 0; level < 5; level++) assert.deepEqual(rgb(level % 4, level), [255, 255, 255])
	spiral(pixels, 1000)
	for (let level = 0; level < 5; level++)
		assert.deepEqual(rgb((level + 1) % 4, level), [255, 255, 255])

	const snowfall = compileEffect(
		{
			...effect,
			type: "snowfall",
			params: { color: "#ffffff", minBrightness: 0, durationMs: 5000, seed: 3 },
		},
		geometry,
	)
	snowfall(pixels, 0)
	const heads = Array.from(
		{ length: 4 },
		(_, column) =>
			Array.from({ length: 5 }, (_, level) => level).find(
				(level) => rgb(column, level)[0] === 255,
			)!,
	)
	snowfall(pixels, 1000)
	for (let column = 0; column < 4; column++)
		assert.deepEqual(rgb(column, (heads[column]! + 4) % 5), [255, 255, 255])
	assert.equal(pixels.filter((v) => v === 255).length, 12)

	assert.throws(() => compileEffect(effect), /requires circular/)
	assert.throws(
		() => compileEffect({ ...effect, params: { direction: "clockwise" } }, geometry),
		/incompatible/,
	)
})

test("spiral colors sweep down the tree and repeat on the scene timeline", () => {
	const geometry = { type: "circular", columns: 8, levels: 5 } as const
	const pixels = new Uint8Array(geometry.columns * geometry.levels * 3)
	const effect: Effect = {
		type: "spiral",
		targets: ["tree"],
		params: { colors: ["#ff0000", "#0000ff", "#00ff00"], width: 8 },
	}
	const render = compileEffect(effect, geometry)
	const atHeight = (level: number) => [...pixels.subarray(level * 3, level * 3 + 3)]

	render(pixels, 29999)
	assert.deepEqual(atHeight(4), [255, 0, 0])
	render(pixels, 30000)
	assert.deepEqual(atHeight(4), [255, 0, 0])
	render(pixels, 32500)
	assert.deepEqual(atHeight(4), [128, 0, 128])
	assert.deepEqual(atHeight(2), [255, 0, 0])
	render(pixels, 35000)
	assert.deepEqual(atHeight(4), [0, 0, 255])
	assert.deepEqual(atHeight(2), [128, 0, 128])
	assert.deepEqual(atHeight(0), [255, 0, 0])

	for (let column = 1; column < geometry.columns; column++)
		assert.deepEqual(pixels.subarray(column * 15, column * 15 + 15), pixels.subarray(0, 15))

	render(pixels, 37500)
	assert.deepEqual(atHeight(0), [128, 0, 128])
	render(pixels, 40000)
	assert.deepEqual(atHeight(0), [0, 0, 255])
	render(pixels, 70000)
	assert.deepEqual(atHeight(0), [0, 255, 0])
	render(pixels, 100000)
	assert.deepEqual(atHeight(0), [255, 0, 0])

	// Recompiling or rendering out of time order preserves the scene's color phase.
	render(pixels, 35000)
	assert.deepEqual(atHeight(2), [128, 0, 128])

	const recompiled = new Uint8Array(pixels.length)

	compileEffect({ ...effect, params: { ...effect.params, colorMode: "transition" } }, geometry)(
		recompiled,
		35000,
	)
	assert.deepEqual(recompiled, pixels)
})

test("spiral edge fading is symmetric, wraps around the tree and preserves rotation", () => {
	const geometry = { type: "circular", columns: 12, levels: 1 } as const
	const pixels = new Uint8Array(36)
	const params = { color: "#ffffff", minBrightness: 0.2, width: 4, durationMs: 12000 }
	const render = compileEffect({ type: "spiral", targets: ["tree"], params }, geometry)
	const brightness = (column: number) => pixels[column * 3]

	render(pixels, 0)
	assert.equal(brightness(0), 153)
	assert.equal(brightness(4), 153)
	assert.equal(brightness(2), 255)
	assert.equal(brightness(11), 51)
	render(pixels, 500)
	assert.equal(brightness(0), brightness(5))
	assert.equal(brightness(1), brightness(4))
	assert.ok(brightness(0)! > 51 && brightness(0)! < 153)
	assert.ok(brightness(1)! > 153 && brightness(1)! < 255)
	render(pixels, 1000)
	assert.equal(brightness(1), 153)
	assert.equal(brightness(3), 255)

	const counter = compileEffect(
		{ type: "spiral", targets: ["tree"], params: { ...params, direction: "counterclockwise" } },
		geometry,
	)
	counter(pixels, 1000)
	assert.equal(brightness(11), 153)
	assert.equal(brightness(1), 255)
})

test("spiral palette changes keep the brightness pattern and rotation phase intact", () => {
	const geometry = { type: "circular", columns: 20, levels: 47 } as const
	const params = { color: "#ffffff", width: 5, durationMs: 3700, turns: 2 }
	const count = geometry.columns * geometry.levels * 3
	const white = new Uint8Array(count)
	const colored = new Uint8Array(count)

	for (const direction of ["clockwise", "counterclockwise"] as const) {
		const reference = compileEffect(
			{ type: "spiral", targets: ["tree"], params: { ...params, direction } },
			geometry,
		)
		const effect: Effect = {
			type: "spiral",
			targets: ["tree"],
			params: {
				...params,
				direction,
				colors: ["#ff0000", "#0000ff"],
				colorIntervalMs: 2000,
				colorTransitionMs: 1000,
			},
		}
		const render = compileEffect(effect, geometry)

		for (const time of [0, 1999, 2000, 2250, 2500, 2750, 3000, 4000, 4500, 5000]) {
			reference(white, time)
			render(colored, time)

			for (let i = 0; i < count; i += 3)
				assert.ok(Math.abs(colored[i]! + colored[i + 2]! - white[i]!) <= 1)
		}
	}
})

test("spiral bands rotate together with a one-column blend at their shared boundaries", () => {
	const geometry = { type: "circular", columns: 8, levels: 5 } as const
	const pixels = new Uint8Array(geometry.columns * geometry.levels * 3)
	const red = [255, 0, 0]
	const white = [255, 255, 255]
	const boundaryColors = new Map([
		[0, [255, 128, 128]],
		[0.25, [255, 64, 64]],
		[3.75, [255, 64, 64]],
		[4, [255, 128, 128]],
		[4.25, [255, 191, 191]],
		[7.75, [255, 191, 191]],
	])
	const effect: Effect = {
		type: "spiral",
		targets: ["tree"],
		params: {
			colorMode: "bands",
			colors: ["#ff0000", "#ffffff"],
			width: 4,
			turns: 1,
			durationMs: 8000,
			edgeFade: 0.5,
			colorIntervalMs: 3000,
			colorTransitionMs: 10000,
		},
	}
	const rgb = (column: number, level: number) => [
		...pixels.subarray((column * 5 + level) * 3, (column * 5 + level + 1) * 3),
	]

	for (const direction of ["clockwise", "counterclockwise"] as const) {
		const render = compileEffect(
			{ ...effect, params: { ...effect.params, direction } },
			geometry,
		)

		for (const time of [0, 250, 500, 1000, 3500, 40000, 41000]) {
			render(pixels, time)

			const rotation = ((time % 8000) / 1000) * (direction === "clockwise" ? 1 : -1)

			for (let column = 0; column < 8; column++) {
				for (let level = 0; level < 5; level++) {
					const offset = (((column - level * 2 - rotation) % 8) + 8) % 8

					assert.deepEqual(
						rgb(column, level),
						boundaryColors.get(offset) ?? (offset < 4 ? red : white),
					)
				}
			}
		}
	}
})

test("spiral band width controls brightness gaps and supports uneven color sectors", () => {
	const geometry = { type: "circular", columns: 7, levels: 1 } as const
	const pixels = new Uint8Array(21)
	const effect: Effect = {
		type: "spiral",
		targets: ["tree"],
		params: {
			colorMode: "bands",
			colors: ["#ff0000", "#00ff00", "#0000ff"],
			width: 1,
			minBrightness: 0.2,
		},
	}

	const assertColors = (colors: number[][]) => {
		for (let column = 0; column < colors.length; column++)
			for (let channel = 0; channel < 3; channel++)
				assert.ok(Math.abs(pixels[column * 3 + channel]! - colors[column]![channel]!) <= 1)
	}

	compileEffect(effect, geometry)(pixels, 0)
	assertColors([
		[128, 0, 26],
		[51, 0, 0],
		[43, 43, 0],
		[0, 255, 0],
		[0, 51, 0],
		[0, 9, 213],
		[0, 0, 51],
	])

	effect.params.width = 10
	compileEffect(effect, geometry)(pixels, 0)
	assertColors([
		[128, 0, 128],
		[255, 0, 0],
		[213, 43, 0],
		[0, 255, 0],
		[0, 255, 0],
		[0, 43, 213],
		[0, 0, 255],
	])
})

test("sparkle overlays white for one frame on every effect, including across renderer reloads", () => {
	const geometry = { type: "circular", columns: 10, levels: 10 } as const
	const original = new Uint8Array(300)
	const pixels = new Uint8Array(300)
	const params = {
		color: "#ff0000",
		color2: "#0000ff",
		minBrightness: 0.2,
		maxBrightness: 0.6,
		cometCount: 1,
		headLength: 1,
	}

	for (const type of [
		"solid",
		"pulse",
		"fade",
		"chase",
		"rainbow",
		"flicker",
		"gradient",
		"spiral",
		"snowfall",
		"aurora",
		"cometRain",
	] as const) {
		const base = compileEffect({ type, targets: ["tree"], params }, geometry)
		const effect: Effect = { type, targets: ["tree"], params: { ...params, sparklePercent: 6 } }
		let render = compileEffect(effect, geometry)
		let previous = new Set<number>()

		for (let frame = 0; frame < 8; frame++) {
			if (frame === 3) render = compileEffect(effect, geometry)

			// Keep the white comet peak offscreen so only sparkles reach full white.
			const time = type === "cometRain" ? 0 : frame * 25
			const flashed = new Set<number>()

			base(original, time)
			render(pixels, time, frame)

			for (let i = 0; i < 100; i++) {
				const rgb = pixels.subarray(i * 3, i * 3 + 3)

				if (rgb.every((channel) => channel === 153)) {
					assert.ok(!previous.has(i))
					flashed.add(i)
				} else {
					assert.deepEqual(rgb, original.subarray(i * 3, i * 3 + 3))
				}
			}

			assert.equal(flashed.size, 6)
			previous = flashed
		}
	}
})

test("a single-pixel effect can sparkle and always restores its original color", () => {
	const pixels = new Uint8Array(3)
	const render = compileEffect({
		type: "solid",
		targets: ["single"],
		params: { color: "#ff0000", sparklePercent: 50 },
	})

	render(pixels, 0)
	assert.deepEqual([...pixels], [255, 0, 0])
	render(pixels, 25)
	assert.deepEqual([...pixels], [255, 255, 255])
	render(pixels, 50)
	assert.deepEqual([...pixels], [255, 0, 0])
})

test("comet rain centers the white peak and fades the full colored trail independently", () => {
	const geometry = { type: "circular", columns: 4, levels: 46 } as const

	for (const [headLength, trailLength] of [
		[1, 10],
		[undefined, 14],
		[8, 15],
		[15, 20],
	] as const) {
		const head = headLength ?? 7
		const effect: Effect = {
			type: "cometRain",
			targets: ["tree"],
			params: {
				colors: ["#ff0000"],
				headLength,
				trailLength,
				cometCount: 1,
				maxBrightness: 0.8,
			},
		}

		assert.throws(() => compileEffect(effect), /circular/)
		const render = compileEffect(effect, geometry)
		const pixels = new Uint8Array(4 * 46 * 3)
		let previous = -1
		let complete = false
		let exited = false

		for (let time = 0; time < 5000; time += 5) {
			render(pixels, time)
			const first = pixels.findIndex(Boolean) / 3

			if (!pixels[first * 3 + 1]) {
				if (previous >= 0 && previous % geometry.levels === 0) exited = true
				previous = -1
				continue
			}

			if (previous >= 0) assert.ok(first === previous || first === previous - 1)
			previous = first

			if (first % geometry.levels !== 10) continue

			assert.ok(pixels.slice((first + trailLength + head) * 3).every((value) => value === 0))
			const whites = []
			for (let i = 0; i < head; i++) {
				const offset = (first + i) * 3
				const white = pixels[offset]!

				assert.ok(white >= 112)
				assert.deepEqual(Array.from(pixels.slice(offset, offset + 3)), [
					white,
					white,
					white,
				])
				whites.push(white)
			}

			assert.deepEqual(whites, [...whites].reverse())
			assert.equal(whites[Math.floor(head / 2)], 204)
			if (head > 2) assert.ok(whites[0]! < 204)

			for (let i = 0; i < trailLength; i++) {
				const offset = (first + head + i) * 3
				const red = Math.round(204 * ((trailLength - i) / trailLength) ** 2)

				assert.deepEqual(Array.from(pixels.slice(offset, offset + 3)), [red, 0, 0])
			}

			complete = true
		}

		assert.ok(complete && exited)
	}
})

test("comet trails keep their launch colors across windows and renderer reloads", () => {
	const geometry = { type: "circular", columns: 16, levels: 64 } as const
	const pixels = new Uint8Array(16 * 64 * 3)
	const colors = ["#ff0000", "#0000ff"]

	for (const trailMode of ["cycle", "cycle10", "random"] as const) {
		const boundary = trailMode === "cycle10" ? 10000 : 15000
		const effect: Effect = {
			type: "cometRain",
			targets: ["tree"],
			params: { colors, trailMode },
		}
		const render = compileEffect(effect, geometry)
		const trails = new Set<string>()

		for (let time = boundary - 2000; time < boundary + 3000; time += 25) {
			render(pixels, time)

			for (let i = 0; i < pixels.length; i += 3) {
				if (pixels[i + 1]) continue
				if (pixels[i]) trails.add("red")
				if (pixels[i + 2]) trails.add("blue")
			}

			if (time === boundary - 25) {
				if (trailMode !== "random") assert.deepEqual([...trails], ["red"])
				else assert.equal(trails.size, 2)
			}

			if (time === boundary + 1200) {
				const replay = new Uint8Array(pixels.length)

				compileEffect(effect, geometry)(replay, time)
				assert.deepEqual(replay, pixels)
				assert.ok(pixels.some((value, i) => i % 3 === 2 && value && !pixels[i - 1]))
				assert.ok(pixels.some((value, i) => i % 3 === 0 && value && !pixels[i + 1]))
			}
		}
	}
})

test("fixed comet counts replace finished flights immediately and allow shared strings", () => {
	const geometry = { type: "circular", columns: 2, levels: 64 } as const
	const pixels = new Uint8Array(geometry.columns * geometry.levels * 3)

	for (const cometCount of [1, 2, 3]) {
		const effect: Effect = {
			type: "cometRain",
			targets: ["tree"],
			params: { cometCount, colors: ["#ff0000"] },
		}
		const render = compileEffect(effect, geometry)
		let mostHeads = 0

		for (let time = 0; time < 20000; time += 25) {
			render(pixels, time)
			assert.ok(pixels.some(Boolean))

			const heads = pixels.filter((value, index) => index % 3 === 1 && value === 255).length

			assert.ok(heads <= cometCount)
			mostHeads = Math.max(mostHeads, heads)
		}

		assert.equal(mostHeads, cometCount)

		const replay = new Uint8Array(pixels.length)

		compileEffect(effect, geometry)(replay, 19975)
		assert.deepEqual(replay, pixels)
	}
})

test("aurora wraps smoothly on the 20 by 47 tree and respects brightness", () => {
	const effect: Effect = {
		type: "aurora",
		targets: ["tree"],
		params: { durationMs: 30000, maxBrightness: 0.8 },
	}

	assert.throws(() => compileEffect(effect), /circular/)

	const render = compileEffect(effect, { type: "circular", columns: 20, levels: 47 })

	function frame(time: number) {
		const pixels = new Uint8Array(940 * 3)

		render(pixels, time)

		return pixels
	}

	const start = frame(0)
	const last = frame(29975)

	assert.deepEqual(frame(30000), start)
	assert.notDeepEqual(frame(7500), start)
	assert.notDeepEqual(start.slice(0, 141), start.slice(141, 282))
	assert.ok(start.every((value, i) => value <= 204 && Math.abs(value - last[i]!) < 30))
})
