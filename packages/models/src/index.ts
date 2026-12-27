import { Type, type Static } from "@sinclair/typebox"
import { Value } from "@sinclair/typebox/value"

const integer = (min: number, max: number) => Type.Integer({ minimum: min, maximum: max })

export const Id = Type.String({ pattern: "^[a-zA-Z0-9_-]{1,64}$" })

export const DeviceId = Type.String({ pattern: "^[A-Z0-9]{6}$" })

export const IPv4 = Type.String({
	pattern:
		"^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$",
})

export const Mode = Type.Union([Type.Literal("listening"), Type.Literal("local")])

export const OutputSchema = Type.Object(
	{
		id: integer(0, 7),
		gpio: integer(0, 39),
		chipset: Type.Literal("WS2811"),
		pixelCount: integer(1, 2048),
		colorOrder: Type.Union(
			(["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"] as const).map((v) => Type.Literal(v)),
		),
	},
	{ additionalProperties: false },
)

export const ConfigFields = {
	hardware: Type.Object(
		{
			board: Type.Union([Type.Literal("wt32-eth01"), Type.Literal("esp32dev")]),
			networkType: Type.Union([Type.Literal("ethernet"), Type.Literal("wifi")]),
		},
		{ additionalProperties: false },
	),
	mode: Mode,
	ddp: Type.Object(
		{
			port: integer(1024, 65535),
			timeoutMs: integer(1000, 60000),
			allowedSources: Type.Array(IPv4, { maxItems: 16, uniqueItems: true }),
		},
		{ additionalProperties: false },
	),
	outputs: Type.Array(OutputSchema, { minItems: 1, maxItems: 4 }),
}

export const ConfigInputSchema = Type.Object(ConfigFields, { additionalProperties: false })

export const ConfigSchema = Type.Object(
	{ deviceId: DeviceId, configVersion: integer(1, 2147483647), ...ConfigFields },
	{ additionalProperties: false },
)

export type DeviceConfig = Static<typeof ConfigSchema>

export type ConfigInput = Static<typeof ConfigInputSchema>

export const SegmentSchema = Type.Object(
	{
		deviceId: DeviceId,
		outputIndex: integer(0, 3),
		startPixel: integer(0, 8191),
		physicalPixelCount: integer(1, 8192),
		elementStartPixel: integer(0, 32767),
		skippedPixels: Type.Array(integer(0, 8191), { maxItems: 8192, uniqueItems: true }),
		reverse: Type.Optional(Type.Boolean()),
	},
	{ additionalProperties: false },
)

export const CircularGeometrySchema = Type.Object(
	{
		type: Type.Literal("circular"),
		columns: integer(2, 32768),
		levels: integer(1, 32768),
	},
	{ additionalProperties: false },
)

export type CircularGeometry = Static<typeof CircularGeometrySchema>

export const ElementSchema = Type.Object(
	{
		id: Id,
		name: Type.String({ minLength: 1, maxLength: 100 }),
		pixelCount: integer(1, 32768),
		segments: Type.Array(SegmentSchema, { minItems: 1, maxItems: 64 }),
		geometry: Type.Optional(CircularGeometrySchema),
	},
	{ additionalProperties: false },
)

export type Element = Static<typeof ElementSchema>

export type CircularLayoutInput = {
	outputIndex: number
	startPixel: number
	columns: number
	pixelsPerString: number
	skippedAtBase: number
	alternate: boolean
	firstReversed: boolean
}

export function generateCircularLayout(
	device: DeviceConfig,
	input: CircularLayoutInput,
): Pick<Element, "pixelCount" | "segments"> & { geometry: CircularGeometry } {
	const { outputIndex, startPixel, columns, pixelsPerString, skippedAtBase } = input
	const out = device.outputs[outputIndex]
	const levels = pixelsPerString - skippedAtBase

	if (
		![outputIndex, startPixel, columns, pixelsPerString, skippedAtBase].every(
			Number.isInteger,
		) ||
		!out ||
		startPixel < 0 ||
		columns < 2 ||
		columns > 64 ||
		skippedAtBase < 0 ||
		levels < 1 ||
		startPixel + columns * pixelsPerString > out.pixelCount
	)
		throw new Error(
			"Layout requires 2–64 strings, usable pixels on each string and a range within the output",
		)

	const segments = Array.from({ length: columns }, (_, column) => {
		const reverse =
			input.alternate && column % 2 === 1 ? !input.firstReversed : input.firstReversed

		return {
			deviceId: device.deviceId,
			outputIndex,
			startPixel: startPixel + column * pixelsPerString,
			physicalPixelCount: pixelsPerString,
			elementStartPixel: column * levels,
			skippedPixels: Array.from(
				{ length: skippedAtBase },
				(_, i) => (reverse ? levels : 0) + i,
			),
			reverse,
		}
	})

	return {
		pixelCount: columns * levels,
		segments,
		geometry: { type: "circular", columns, levels },
	}
}

export const Color = Type.String({ pattern: "^#[0-9a-fA-F]{6}$" })

export const auroraDurationMs = 30000

export const spiralDefaults = {
	colorIntervalMs: 30000,
	colorTransitionMs: 10000,
	edgeFade: 0.25,
} as const

export const EffectSchema = Type.Object(
	{
		type: Type.Union(
			(
				[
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
				] as const
			).map((v) => Type.Literal(v)),
		),
		targets: Type.Array(Id, { minItems: 1, maxItems: 256, uniqueItems: true }),
		params: Type.Object(
			{
				color: Type.Optional(Color),
				color2: Type.Optional(Color),
				colors: Type.Optional(Type.Array(Color, { minItems: 1, maxItems: 16 })),
				trailMode: Type.Optional(
					Type.Union([
						Type.Literal("cycle"),
						Type.Literal("cycle10"),
						Type.Literal("random"),
					]),
				),
				cometCount: Type.Optional(integer(1, 256)),
				headLength: Type.Optional(integer(1, 15)),
				trailLength: Type.Optional(integer(10, 20)),
				colorMode: Type.Optional(
					Type.Union([Type.Literal("transition"), Type.Literal("bands")]),
				),
				colorIntervalMs: Type.Optional(integer(50, 3600000)),
				colorTransitionMs: Type.Optional(integer(50, 3600000)),
				edgeFade: Type.Optional(Type.Number({ minimum: 0, maximum: 0.5 })),
				durationMs: Type.Optional(integer(50, 3600000)),
				minBrightness: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
				maxBrightness: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
				sparklePercent: Type.Optional(Type.Number({ minimum: 0, maximum: 50 })),
				width: Type.Optional(integer(1, 32768)),
				seed: Type.Optional(integer(0, 2147483647)),
				direction: Type.Optional(
					Type.Union([
						Type.Literal("clockwise"),
						Type.Literal("counterclockwise"),
						Type.Literal("up"),
						Type.Literal("down"),
					]),
				),
				turns: Type.Optional(integer(1, 16)),
				smoothRed: Type.Optional(Type.Boolean()),
			},
			{ additionalProperties: false },
		),
	},
	{ additionalProperties: false },
)

export type Effect = Static<typeof EffectSchema>

export function validateEffectParams(effect: Effect): void {
	if (
		effect.type === "spiral" &&
		effect.params.colorMode !== "bands" &&
		(effect.params.colorTransitionMs ?? spiralDefaults.colorTransitionMs) >
			(effect.params.colorIntervalMs ?? spiralDefaults.colorIntervalMs)
	)
		throw new Error("Color transition duration cannot exceed the color change interval")
}

export function requiresCircularGeometry(effect: Effect): boolean {
	return (
		effect.params.direction !== undefined ||
		effect.type === "gradient" ||
		effect.type === "spiral" ||
		effect.type === "snowfall" ||
		effect.type === "aurora" ||
		effect.type === "cometRain"
	)
}

export function validateEffectGeometry(effect: Effect, geometry?: CircularGeometry): void {
	const direction = effect.params.direction
	const angular = direction === "clockwise" || direction === "counterclockwise"
	const vertical = direction === "up" || direction === "down"

	if (
		direction &&
		!(
			effect.type === "chase" ||
			effect.type === "rainbow" ||
			(effect.type === "spiral" && angular) ||
			(effect.type === "gradient" && vertical)
		)
	)
		throw new Error("Direction is incompatible with the effect")

	if (requiresCircularGeometry(effect) && !geometry)
		throw new Error("Spatial effect requires circular element geometry")
}

export const SceneSchema = Type.Object(
	{
		id: Id,
		name: Type.String({ minLength: 1, maxLength: 100 }),
		effects: Type.Array(EffectSchema, { maxItems: 256 }),
	},
	{ additionalProperties: false },
)

export type Scene = Static<typeof SceneSchema>

export const OverrideSchema = Type.Object(
	{
		elementId: Type.Optional(Id),
		deviceId: Type.Optional(DeviceId),
		outputIndex: Type.Optional(integer(0, 3)),
		color: Color,
		brightness: Type.Number({ minimum: 0, maximum: 1 }),
		pixel: Type.Optional(integer(0, 32767)),
	},
	{ additionalProperties: false },
)

export type Override = Static<typeof OverrideSchema>

export const HeartbeatSchema = Type.Object(
	{
		uptime: Type.Number({ minimum: 0 }),
		firmwareVersion: Type.String({ maxLength: 64 }),
		board: Type.String({ maxLength: 32 }),
		mode: Mode,
		network: Type.Object(
			{
				type: Type.Union([Type.Literal("ethernet"), Type.Literal("wifi")]),
				connected: Type.Boolean(),
				ip: IPv4,
				rssi: Type.Optional(Type.Number({ minimum: -150, maximum: 0 })),
			},
			{ additionalProperties: false },
		),
		freeHeap: Type.Number({ minimum: 0 }),
		minHeap: Type.Number({ minimum: 0 }),
		networkStack: Type.Number({ minimum: 0 }),
		lightingStack: Type.Number({ minimum: 0 }),
		ddpFps: Type.Number({ minimum: 0 }),
		ledFps: Type.Number({ minimum: 0 }),
		droppedFrames: Type.Number({ minimum: 0 }),
		incompleteFrames: Type.Number({ minimum: 0 }),
		lastDdpMs: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
		renderDurationUs: Type.Number({ minimum: 0 }),
		configVersion: integer(1, 2147483647),
		lastError: Type.Optional(Type.String({ maxLength: 512 })),
	},
	{ additionalProperties: false },
)

export type Heartbeat = Static<typeof HeartbeatSchema>

export const StatusSchema = Type.Object({
	...HeartbeatSchema.properties,
	deviceId: DeviceId,
	lastSeen: Type.String(),
	address: IPv4,
})

export type DeviceStatus = Static<typeof StatusSchema>

export type Device = {
	deviceId: string
	hardwareId: string
	name: string
	config: DeviceConfig
	createdAt: string
	revoked?: boolean
}

export const ShowSchema = Type.Object({
	sceneId: Type.Union([Id, Type.Null()]),
	overrides: Type.Array(OverrideSchema),
	version: Type.Integer({ minimum: 1 }),
	startedAt: Type.String(),
})

export type DesiredShow = Static<typeof ShowSchema>

export const GuestModeSchema = Type.Union([
	Type.Literal("off"),
	Type.Literal("on"),
	Type.Literal("auto"),
])

export const GeneralSettingsSchema = Type.Object(
	{
		guestMode: GuestModeSchema,
		treeElementId: Type.Union([Id, Type.Null()]),
	},
	{ additionalProperties: false },
)

export type GeneralSettings = Static<typeof GeneralSettingsSchema>

export const defaultGeneralSettings: GeneralSettings = { guestMode: "off", treeElementId: null }

// Hexadecimal colors in logical column-major order, with six characters per light.
export const DrawingColorsSchema = Type.String({ pattern: "^[0-9a-fA-F]+$", maxLength: 32768 * 6 })

export const GuestDrawingSchema = Type.Object(
	{
		elementId: Id,
		geometry: CircularGeometrySchema,
		colors: Type.Optional(DrawingColorsSchema),
		expiresAt: Type.Integer({ minimum: 0 }),
	},
	{ additionalProperties: false },
)

export type GuestDrawing = Static<typeof GuestDrawingSchema>

export type GuestTurn = { status: "drawing" } | { status: "waiting"; position: number }

export const safePins: Record<DeviceConfig["hardware"]["board"], readonly number[]> = {
	"wt32-eth01": [4, 14, 32, 33],
	esp32dev: [4, 13, 14, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33],
}

export function validateConfig(config: DeviceConfig): void {
	if (!Value.Check(ConfigSchema, config)) throw new Error("Invalid device configuration")

	const pins = new Set<number>()
	const ids = new Set<number>()
	let total = 0

	if (
		config.hardware.networkType !==
		(config.hardware.board === "wt32-eth01" ? "ethernet" : "wifi")
	)
		throw new Error("Board/network profile mismatch")

	for (const output of config.outputs) {
		if (!safePins[config.hardware.board].includes(output.gpio))
			throw new Error(`GPIO ${output.gpio} is unavailable on ${config.hardware.board}`)

		if (pins.has(output.gpio) || ids.has(output.id))
			throw new Error("Duplicate GPIO or output ID")

		pins.add(output.gpio)
		ids.add(output.id)
		total += output.pixelCount
	}

	if (total > 4096) throw new Error("Firmware supports at most 4096 physical pixels")
}

export function defaultConfig(
	deviceId: string,
	board: DeviceConfig["hardware"]["board"],
): DeviceConfig {
	return {
		deviceId,
		configVersion: 1,
		hardware: { board, networkType: board === "wt32-eth01" ? "ethernet" : "wifi" },
		mode: "listening",
		ddp: { port: 4048, timeoutMs: 5000, allowedSources: [] },
		outputs: [{ id: 0, gpio: 4, chipset: "WS2811", pixelCount: 100, colorOrder: "GRB" }],
	}
}

export function classifyHealth(
	status: DeviceStatus | undefined,
	now = Date.now(),
): { connectivity: "online" | "warning" | "offline"; health: "healthy" | "warning" | "unknown" } {
	const age = status ? now - Date.parse(status.lastSeen) : Infinity

	return {
		connectivity: age > 20000 ? "offline" : age > 10000 ? "warning" : "online",
		health:
			!status || age > 20000
				? "unknown"
				: status.lastError || status.freeHeap < 20000 || !status.network.connected
					? "warning"
					: "healthy",
	}
}

export type PixelLink = { logical: number; physical: number }

export type CompiledMapping = { elementId: string; deviceId: string; links: PixelLink[] }

export function compileMappings(
	devices: DeviceConfig[],
	elements: Element[],
): { mappings: CompiledMapping[]; skipped: Map<string, number[]> } {
	for (const d of devices) validateConfig(d)

	const configs = new Map(devices.map((d) => [d.deviceId, d]))
	const occupied = new Set<string>()
	const mappings: CompiledMapping[] = []
	const skipped = new Map<string, number[]>()
	const elementIds = new Set<string>()

	for (const el of elements) {
		if (!Value.Check(ElementSchema, el) || elementIds.has(el.id))
			throw new Error("Invalid or duplicate element")

		if (el.geometry && el.geometry.columns * el.geometry.levels !== el.pixelCount)
			throw new Error(`Geometry dimensions must match logical pixel count: ${el.id}`)

		elementIds.add(el.id)

		const logicalUsed = new Set<number>()

		for (const seg of el.segments) {
			const dev = configs.get(seg.deviceId)
			const out = dev?.outputs[seg.outputIndex]

			if (!dev || !out || seg.startPixel + seg.physicalPixelCount > out.pixelCount)
				throw new Error(`Segment outside output: ${el.id}`)

			const omitted = new Set(seg.skippedPixels)

			if (
				omitted.size !== seg.skippedPixels.length ||
				seg.skippedPixels.some((p) => p < 0 || p >= seg.physicalPixelCount)
			)
				throw new Error("Invalid skipped pixel indexes (relative to segment)")

			const base =
				dev.outputs.slice(0, seg.outputIndex).reduce((n, o) => n + o.pixelCount, 0) +
				seg.startPixel
			const logicalCount = seg.physicalPixelCount - omitted.size
			let logicalOffset = 0
			const links: PixelLink[] = []

			for (let p = 0; p < seg.physicalPixelCount; p++) {
				const physical = base + p
				const key = `${seg.deviceId}:${physical}`

				if (occupied.has(key)) throw new Error(`Physical overlap at ${key}`)

				occupied.add(key)

				if (omitted.has(p)) {
					const list = skipped.get(seg.deviceId) ?? []

					list.push(physical)
					skipped.set(seg.deviceId, list)
					continue
				}

				const logical =
					seg.elementStartPixel +
					(seg.reverse ? logicalCount - 1 - logicalOffset : logicalOffset)

				if (logical >= el.pixelCount || logicalUsed.has(logical))
					throw new Error(`Logical overlap or boundary: ${el.id}`)

				logicalUsed.add(logical)
				links.push({ logical, physical })
				logicalOffset++
			}

			mappings.push({ elementId: el.id, deviceId: seg.deviceId, links })
		}

		if (logicalUsed.size !== el.pixelCount)
			throw new Error(`Element ${el.id} must map every logical pixel exactly once`)
	}

	return { mappings, skipped }
}
