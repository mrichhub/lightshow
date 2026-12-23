import {
	requiresCircularGeometry,
	spiralDefaults,
	validateEffectGeometry,
	validateEffectParams,
	type CircularGeometry,
	type Effect,
} from "@lightshow/models"

export type RenderEffect = (pixels: Uint8Array, timeMs: number) => void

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

	return (pixels, time) => {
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

					r = bandColor[0]
					g = bandColor[1]
					b = bandColor[2]
					brightness = offset - band * sectorWidth < width ? max : min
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
	}
}
