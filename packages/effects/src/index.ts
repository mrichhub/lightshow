import {
	requiresCircularGeometry,
	auroraDurationMs,
	spiralDefaults,
	validateEffectGeometry,
	validateEffectParams,
	type CircularGeometry,
	type Effect,
} from "@lightshow/models"

export type RenderEffect = (pixels: Uint8Array, timeMs: number, frameIndex?: number) => void

export function colorRGB(hex = "#ffffff"): [number, number, number] {
	const n = Number.parseInt(hex.slice(1), 16)

	return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n)))

function hash(n: number) {
	n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)
	n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)

	return ((n ^ (n >>> 16)) >>> 0) / 4294967295
}

function wrap(value: number, length: number): number {
	return ((value % length) + length) % length
}

function smoothstep(value: number): number {
	const k = Math.max(0, Math.min(1, value))

	return k * k * (3 - 2 * k)
}

function compileSparkle(percent: number, maxBrightness: number, seed: number) {
	const white = byte(255 * maxBrightness)
	let order: Uint32Array | undefined
	let nextFrame = 0

	return (pixels: Uint8Array, frameIndex = nextFrame++) => {
		const count = pixels.length / 3

		if (order?.length !== count) {
			order = Uint32Array.from({ length: count }, (_, i) => i)

			// Keep the two alternating groups stable across renderer reloads.
			for (let i = count - 1; i > 0; i--) {
				const j = Math.min(i, Math.floor(hash(seed + i) * (i + 1)))
				const pixel = order[i]!

				order[i] = order[j]!
				order[j] = pixel
			}
		}

		// A pixel belongs to only one group, so it always rests on the following frame.
		const half = Math.floor(count / 2)
		const start = frameIndex % 2 === 0 ? 0 : half
		const end = frameIndex % 2 === 0 ? half : count
		const expected = ((end - start) * percent) / 50
		const amount = Math.floor(expected) + Number(Math.random() < expected % 1)

		// Sample without replacement, using stochastic rounding for small elements.
		for (let i = start; i < start + amount; i++) {
			const j = i + Math.floor(Math.random() * (end - i))
			const selected = order[j]!

			order[j] = order[i]!
			order[i] = selected
			pixels[selected * 3] = white
			pixels[selected * 3 + 1] = white
			pixels[selected * 3 + 2] = white
		}
	}
}

function compileCometRain(
	params: Effect["params"],
	{ columns, levels }: CircularGeometry,
): RenderEffect {
	const colors = (params.colors ?? [params.color ?? "#ffffff"]).map(colorRGB)
	const duration = params.durationMs ?? 2000
	const seed = params.seed ?? 1
	const head = params.headLength ?? 7
	const trail = params.trailLength ?? 15
	const brightness = params.maxBrightness ?? 1
	const count = params.cometCount
	const interval = params.trailMode === "cycle10" ? 10000 : 15000
	const spacing = duration / Math.ceil(columns / 4)
	const length = head + trail
	const center = Math.floor((head - 1) / 2)
	const fade = Float64Array.from({ length }, (_, offset) => {
		if (offset < head) {
			const distance = center - Math.min(offset, head - 1 - offset)

			return brightness * (1 - (0.45 * distance) / Math.max(1, center))
		}

		const remaining = (length - offset) / trail

		return brightness * remaining * remaining
	})
	const period = duration * 2
	const phases = Float64Array.from(
		{ length: count ?? 0 },
		(_, slot) => hash(seed + slot) * period,
	)

	function drawComet(pixels: Uint8Array, key: number, start: number, progress: number) {
		const column = Math.floor(hash(key + 2) * columns) % columns
		const index =
			params.trailMode === "random"
				? Math.floor(hash(key + 3) * colors.length)
				: Math.max(0, Math.floor(start / interval))
		const color = colors[index % colors.length]!
		const front = Math.round(progress * (levels + length - 2))

		for (let offset = 0; offset < length; offset++) {
			const level = levels - 1 - front + offset

			if (level < 0 || level >= levels) continue

			const pixel = (column * levels + level) * 3
			const intensity = fade[offset]!

			// Overlapping comets share a string without dimming the brighter head.
			for (let channel = 0; channel < 3; channel++) {
				const value = offset < head ? 255 : color[channel]!

				pixels[pixel + channel] = Math.max(
					pixels[pixel + channel]!,
					byte(value * intensity),
				)
			}
		}
	}

	// Reconstruct only launches that can still be visible, even after a scene reload.
	return (pixels, time) => {
		if (pixels.length !== columns * levels * 3)
			throw new Error("Geometry dimensions do not match effect buffer")

		pixels.fill(0)

		if (count !== undefined) {
			// Each slot runs two flights per cycle. A random split varies their
			// speeds while keeping the current flight directly seekable.
			for (let slot = 0; slot < count; slot++) {
				const phase = phases[slot]!
				const cycle = Math.floor((time + phase) / period)
				const start = cycle * period - phase
				const age = time - start
				const key = seed + (cycle * count + slot) * 8
				const split = duration * (0.5 + hash(key + 1))

				if (age < split) drawComet(pixels, key, start, age / split)
				else drawComet(pixels, key + 4, start + split, (age - split) / (period - split))
			}

			return
		}

		const first = Math.floor((time - duration * 1.5) / spacing)
		const last = Math.floor(time / spacing)

		for (let launch = first; launch <= last; launch++) {
			const key = seed + launch * 4
			const start = (launch + hash(key)) * spacing
			const progress = (time - start) / (duration * (0.5 + hash(key + 1)))

			if (progress < 0 || progress >= 1) continue

			drawComet(pixels, key, start, progress)
		}
	}
}

function compileAurora(
	{ columns, levels }: CircularGeometry,
	duration: number,
	min: number,
	max: number,
): RenderEffect {
	const cycle = 2 * Math.PI
	const angles = Array.from({ length: columns }, (_, column) => (cycle * column) / columns)
	const heights = Array.from({ length: levels }, (_, level) => (level + 0.5) / levels)

	return (pixels, time) => {
		const phase = cycle * ((time % duration) / duration)
		let offset = 0

		for (const angle of angles) {
			// Integer harmonics keep the folds continuous around the tree and across loops.
			const drift = angle - phase
			const fold = Math.sin(3 * drift + 0.6 * Math.sin(angle + phase))
			const crest = 0.58 + 0.2 * Math.sin(2 * drift) + 0.1 * fold
			const intensity = 0.65 + 0.35 * Math.cos(5 * drift + phase)
			const teal = 0.5 + 0.5 * Math.sin(drift + fold)
			const violet = smoothstep((crest - 0.55) / 0.25)

			for (const height of heights) {
				const distance = height - crest
				const curtain =
					intensity * smoothstep(1 - Math.abs(distance) / (distance > 0 ? 0.13 : 0.48))
				const rim = violet * smoothstep(1 - Math.abs(distance) / 0.09)
				const glow = curtain * (1 - rim)
				const brightness = min + (max - min) * Math.max(curtain, rim)

				pixels[offset++] = byte(brightness * (6 + 10 * glow + 139 * rim))
				pixels[offset++] = byte(brightness * (24 + 220 * glow + 46 * rim))
				pixels[offset++] = byte(brightness * (120 + (150 * teal - 50) * glow + 135 * rim))
			}
		}
	}
}

export function compileEffect(effect: Effect, geometry?: CircularGeometry): RenderEffect {
	validateEffectParams(effect)
	validateEffectGeometry(effect, geometry)

	const color = colorRGB(effect.params.color)
	const other = colorRGB(effect.params.color2 ?? "#000000")
	const duration = effect.params.durationMs ?? 2000
	const min = effect.params.minBrightness ?? 0.1
	const max = effect.params.maxBrightness ?? 1
	const width = effect.params.width ?? (effect.type === "snowfall" ? 1 : 5)
	const seed = effect.params.seed ?? 1
	const sparklePercent = effect.params.sparklePercent ?? 0
	const sparkle = sparklePercent > 0 ? compileSparkle(sparklePercent, max, seed) : undefined
	if (effect.type === "aurora") {
		const aurora = compileAurora(
			geometry!,
			effect.params.durationMs ?? auroraDurationMs,
			min,
			max,
		)

		return (pixels, time, frameIndex) => {
			aurora(pixels, time)
			sparkle?.(pixels, frameIndex)
		}
	}

	if (effect.type === "cometRain") {
		const rain = compileCometRain(effect.params, geometry!)

		return (pixels, time, frameIndex) => {
			rain(pixels, time)
			sparkle?.(pixels, frameIndex)
		}
	}

	const smoothRed = effect.params.smoothRed ?? false
	const spatial = requiresCircularGeometry(effect) ? geometry : undefined
	const direction = effect.params.direction
	const horizontal =
		direction === "clockwise" || direction === "counterclockwise" || effect.type === "spiral"
	const backward = direction === "counterclockwise" || direction === "down"
	const axisLength = spatial ? (horizontal ? spatial.columns : spatial.levels) : 0
	const palette =
		effect.type === "spiral" && effect.params.colors
			? effect.params.colors.map(colorRGB)
			: [color]
	const individualBands = effect.type === "spiral" && effect.params.colorMode === "bands"
	const sectorWidth = axisLength / palette.length
	const halfMargin = Math.min(1, sectorWidth) / 2
	const colorInterval = effect.params.colorIntervalMs ?? spiralDefaults.colorIntervalMs
	const colorTransition = effect.params.colorTransitionMs ?? spiralDefaults.colorTransitionMs
	const edgeFade = Math.min(
		width * (effect.params.edgeFade ?? spiralDefaults.edgeFade),
		Math.max(0, (axisLength - width) / 2),
	)
	const spiralDepths =
		spatial && effect.type === "spiral" && !individualBands && palette.length > 1
			? Float64Array.from(
					{ length: spatial.columns * spatial.levels },
					(_, i) =>
						(spatial.levels - 1 - (i % spatial.levels)) /
						Math.max(1, spatial.levels - 1),
				)
			: undefined
	const transitionSpan = spatial?.levels === 1 ? 1 : 2
	const positions = spatial
		? Float64Array.from({ length: spatial.columns * spatial.levels }, (_, i) => {
				const column = Math.floor(i / spatial.levels)
				const level = i % spatial.levels

				if (effect.type === "spiral")
					return (
						column -
						((effect.params.turns ?? 1) * level * spatial.columns) /
							Math.max(1, spatial.levels - 1)
					)

				const position = horizontal ? column : level

				return backward ? axisLength - 1 - position : position
			})
		: undefined
	const flakeOffsets =
		spatial && effect.type === "snowfall"
			? Float64Array.from({ length: spatial.columns }, (_, column) => hash(seed + column))
			: undefined

	return (pixels, time, frameIndex) => {
		const phase = (((time % duration) + duration) % duration) / duration
		const count = pixels.length / 3
		const chaseLength = positions ? axisLength : count
		const chaseHead = Math.floor(phase * chaseLength)
		const cycle = spiralDepths ? Math.max(0, Math.floor(time / colorInterval)) : 0
		const from = palette[Math.max(0, cycle - 1) % palette.length]!
		const to = palette[cycle % palette.length]!
		const progress = (time - cycle * colorInterval) / colorTransition

		if (positions && positions.length !== count)
			throw new Error("Geometry dimensions do not match effect buffer")

		for (let i = 0; i < count; i++) {
			let r = from[0]
			let g = from[1]
			let b = from[2]
			let brightness = max

			if (effect.type === "pulse")
				brightness = min + ((max - min) * (1 - Math.cos(phase * Math.PI * 2))) / 2

			if (effect.type === "fade") {
				const k = (1 - Math.cos(phase * Math.PI * 2)) / 2

				r = r * (1 - k) + other[0] * k
				g = g * (1 - k) + other[1] * k
				b = b * (1 - k) + other[2] * k
			}

			if (effect.type === "chase")
				brightness =
					wrap((positions?.[i] ?? i) - chaseHead, chaseLength) < width ? max : min

			if (effect.type === "flicker")
				brightness = min + (max - min) * hash(seed + i + Math.floor(time / 60) * 131)

			if (effect.type === "rainbow") {
				const h =
					(positions
						? wrap(positions[i]! / axisLength - phase, 1)
						: (i / count + phase) % 1) * 6
				const blend = 1 - Math.abs((h % 2) - 1)
				const redTransition = smoothRed && (h < 1 || h >= 5)
				// Ease near zero while matching the linear ramp's slope at yellow and magenta.
				const x = 255 * (redTransition ? blend * blend * (2 - blend) : blend)

				r = h < 1 || h >= 5 ? 255 : h < 2 || h >= 4 ? x : 0
				g = h < 1 ? x : h < 3 ? 255 : h < 4 ? x : 0
				b = h < 2 ? 0 : h < 3 ? x : h < 5 ? 255 : x
			}

			if (effect.type === "gradient") {
				const k = positions![i]! / Math.max(1, axisLength - 1)

				r = r * (1 - k) + other[0] * k
				g = g * (1 - k) + other[1] * k
				b = b * (1 - k) + other[2] * k
			}

			if (effect.type === "spiral") {
				const offset = wrap(
					positions![i]! - phase * axisLength * (backward ? -1 : 1),
					axisLength,
				)

				if (individualBands) {
					const band = Math.min(palette.length - 1, Math.floor(offset / sectorWidth))
					const bandColor = palette[band]!
					const local = offset - band * sectorWidth

					r = bandColor[0]
					g = bandColor[1]
					b = bandColor[2]
					brightness = local < width ? max : min

					const distance = Math.min(local, sectorWidth - local)

					if (palette.length > 1 && distance < halfMargin) {
						const previous = local < halfMargin
						const neighbor = palette[wrap(band + (previous ? -1 : 1), palette.length)]!
						const neighborBrightness = previous && width < sectorWidth ? min : max
						const blend = (halfMargin - distance) / (2 * halfMargin)

						r = r * brightness * (1 - blend) + neighbor[0] * neighborBrightness * blend
						g = g * brightness * (1 - blend) + neighbor[1] * neighborBrightness * blend
						b = b * brightness * (1 - blend) + neighbor[2] * neighborBrightness * blend
						brightness = 1
					}
				} else if (edgeFade > 0) {
					// Measure around the ribbon center so both feathered edges wrap seamlessly.
					const distance = Math.abs(
						wrap(offset - width / 2 + axisLength / 2, axisLength) - axisLength / 2,
					)

					brightness =
						min +
						(max - min) * smoothstep((width / 2 + edgeFade - distance) / (2 * edgeFade))
				} else {
					brightness = offset < width ? max : min
				}

				if (spiralDepths && from !== to) {
					// The fade takes half the transition time, with its arrival delayed toward the base.
					const k = smoothstep(transitionSpan * progress - spiralDepths[i]!)

					r = r * (1 - k) + to[0] * k
					g = g * (1 - k) + to[1] * k
					b = b * (1 - k) + to[2] * k
				}
			}

			if (effect.type === "snowfall") {
				const offset = flakeOffsets![Math.floor(i / axisLength)]!
				const head = axisLength - 1 - Math.floor(wrap(phase + offset, 1) * axisLength)
				const distance = positions![i]! - head

				brightness =
					distance >= 0 && distance < width
						? min + (max - min) * (1 - distance / width)
						: min
			}

			pixels[i * 3] = byte(r * brightness)
			pixels[i * 3 + 1] = byte(g * brightness)
			pixels[i * 3 + 2] = byte(b * brightness)
		}

		sparkle?.(pixels, frameIndex)
	}
}
