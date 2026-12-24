import {
	compileMappings,
	defaultGeneralSettings,
	type GeneralSettings,
	type GuestDrawing,
	type DeviceConfig,
	type Element,
	type Scene,
	type Override,
} from "@lightshow/models"
import { compileEffect, colorRGB, type RenderEffect } from "@lightshow/effects"

export class Renderer {
	readonly physical = new Map<string, Buffer>()
	readonly logical = new Map<string, Buffer>()
	private compiled: ReturnType<typeof compileMappings>
	private effects: { render: RenderEffect; target: Buffer }[] = []
	private guestTarget?: Buffer
	private guestGeometry?: Element["geometry"]
	private guestDrawing?: { colors?: Buffer; expiresAt: number }
	private overrides: {
		buffer: Buffer
		rgb: [number, number, number]
		pixel?: number
		base: number
		length: number
		physical: boolean
	}[] = []

	constructor(
		readonly devices: DeviceConfig[],
		readonly elements: Element[],
		scene: Scene | null,
		overrides: Override[] = [],
		private settings: GeneralSettings = defaultGeneralSettings,
	) {
		this.compiled = compileMappings(devices, elements)

		for (const d of devices)
			this.physical.set(
				d.deviceId,
				Buffer.alloc(d.outputs.reduce((n, o) => n + o.pixelCount * 3, 0)),
			)

		for (const e of elements) this.logical.set(e.id, Buffer.alloc(e.pixelCount * 3))

		const tree = elements.find((element) => element.id === settings.treeElementId)

		if (settings.guestMode !== "off" && tree?.geometry) {
			this.guestTarget = this.logical.get(tree.id)
			this.guestGeometry = tree.geometry
		}

		for (const effect of scene?.effects ?? []) {
			for (const id of effect.targets) {
				const element = elements.find((e) => e.id === id)
				const target = this.logical.get(id)

				if (!element || !target) throw new Error("Unknown effect target")

				this.effects.push({ render: compileEffect(effect, element.geometry), target })
			}
		}

		for (const o of overrides) {
			const rgb = colorRGB(o.color).map((n) => Math.round(n * o.brightness)) as [
				number,
				number,
				number,
			]

			if (o.elementId) {
				const b = this.logical.get(o.elementId)

				if (b)
					this.overrides.push({
						buffer: b,
						rgb,
						pixel: o.pixel,
						base: 0,
						length: b.length / 3,
						physical: false,
					})
			} else {
				const device = devices.find((d) => d.deviceId === o.deviceId)
				const out = device?.outputs[o.outputIndex ?? -1]
				const b = this.physical.get(o.deviceId!)

				if (device && out && b)
					this.overrides.push({
						buffer: b,
						rgb,
						pixel: o.pixel,
						base: device.outputs
							.slice(0, o.outputIndex)
							.reduce((n, p) => n + p.pixelCount, 0),
						length: out.pixelCount,
						physical: true,
					})
			}
		}
	}

	setGuestDrawing(drawing: GuestDrawing | null) {
		this.guestDrawing = undefined

		if (
			!drawing ||
			!this.guestTarget ||
			!this.guestGeometry ||
			drawing.elementId !== this.settings.treeElementId ||
			drawing.geometry.columns !== this.guestGeometry.columns ||
			drawing.geometry.levels !== this.guestGeometry.levels
		)
			return

		if (drawing.colors !== undefined && drawing.colors.length !== this.guestTarget.length * 2)
			return

		const colors = drawing.colors === undefined ? undefined : Buffer.from(drawing.colors, "hex")

		if (colors && colors.length !== this.guestTarget.length) return

		this.guestDrawing = { colors, expiresAt: drawing.expiresAt }
	}

	private apply(o: (typeof this.overrides)[number]) {
		for (let i = o.pixel ?? 0; i < (o.pixel === undefined ? o.length : o.pixel + 1); i++) {
			const p = (o.base + i) * 3

			o.buffer[p] = o.rgb[0]
			o.buffer[p + 1] = o.rgb[1]
			o.buffer[p + 2] = o.rgb[2]
		}
	}

	frame(timeMs: number, frameIndex?: number): Map<string, Buffer> {
		for (const b of this.physical.values()) b.fill(0)

		for (const b of this.logical.values()) b.fill(0)

		for (const effect of this.effects) effect.render(effect.target, timeMs, frameIndex)

		if (this.guestTarget) {
			const drawing =
				this.guestDrawing && this.guestDrawing.expiresAt > Date.now()
					? this.guestDrawing
					: undefined

			if (drawing?.colors) drawing.colors.copy(this.guestTarget)
			else if (drawing || this.settings.guestMode === "on") this.guestTarget.fill(0)
		}

		for (const o of this.overrides) if (!o.physical) this.apply(o)

		for (const m of this.compiled.mappings) {
			const logical = this.logical.get(m.elementId)!
			const physical = this.physical.get(m.deviceId)!

			for (const link of m.links) {
				const a = link.logical * 3
				const b = link.physical * 3

				physical[b] = logical[a]!
				physical[b + 1] = logical[a + 1]!
				physical[b + 2] = logical[a + 2]!
			}
		}

		for (const o of this.overrides) if (o.physical) this.apply(o)

		for (const [id, skips] of this.compiled.skipped) {
			const b = this.physical.get(id)!

			for (const p of skips) {
				b[p * 3] = 0
				b[p * 3 + 1] = 0
				b[p * 3 + 2] = 0
			}
		}

		return this.physical
	}
}
