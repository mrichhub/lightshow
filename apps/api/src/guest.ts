import type { ServerResponse } from "node:http"
import type { FastifyInstance, FastifyRequest } from "fastify"
import { Type } from "@sinclair/typebox"
import type { Db } from "mongodb"
import {
	DrawingColorsSchema,
	defaultGeneralSettings,
	type CircularGeometry,
	type GuestDrawing,
	type GuestTurn,
} from "@lightshow/models"
import { token, tokenHash } from "@lightshow/models/security"
import { topics, type Bus } from "@lightshow/messaging"
import { collections } from "./store.js"

const leaseMs = 15000

const drawingLeaseMs = 8000

const capacity = 32

function fault(statusCode: number, message: string): never {
	throw Object.assign(new Error(message), { statusCode })
}

interface GuestConnection {
	send(event: string, data: unknown): void
	close(): void
}

interface GuestSession {
	hash: string
	connection: GuestConnection
	lastSeen: number
	lastPaint: number
}

// Each exclusive guest app can own a queue with the same turn and lease protocol.
export class ExclusiveGuestQueue {
	private sessions: GuestSession[] = []

	constructor(private onActiveChange: () => void) {}

	get active() {
		return this.sessions[0]
	}

	get full() {
		return this.sessions.length >= capacity
	}

	join(connection: GuestConnection, metadata: Record<string, unknown>) {
		const value = token()
		const session = { hash: tokenHash(value), connection, lastSeen: Date.now(), lastPaint: 0 }
		const previous = this.active

		this.sessions.push(session)
		connection.send("session", { ...metadata, token: value })
		this.notify(previous)

		return session.hash
	}

	private notify(previous: GuestSession | undefined) {
		if (previous !== this.active) this.onActiveChange()

		this.sessions.forEach((session, index) => {
			const turn: GuestTurn =
				index === 0 ? { status: "drawing" } : { status: "waiting", position: index }

			session.connection.send("turn", turn)
		})
	}

	require(hash: string) {
		this.expire()

		const session = this.sessions.find((s) => s.hash === hash)

		if (!session) fault(401, "Your turn has ended. Tap Begin to join again.")

		return session
	}

	remove(hash: string) {
		this.expire()

		const previous = this.active
		const session = this.sessions.find((s) => s.hash === hash)

		if (!session) return

		this.sessions = this.sessions.filter((s) => s !== session)
		session.connection.close()
		this.notify(previous)
	}

	expire(now = Date.now()) {
		const expired = this.sessions.filter((s) => now - s.lastSeen >= leaseMs)

		if (!expired.length) return

		const previous = this.active

		this.sessions = this.sessions.filter((s) => now - s.lastSeen < leaseMs)

		for (const session of expired) session.connection.close()

		this.notify(previous)
	}

	clear(message: string) {
		const previous = this.active
		const sessions = this.sessions

		this.sessions = []

		for (const session of sessions) {
			session.connection.send("ended", { message })
			session.connection.close()
		}

		if (previous) this.onActiveChange()
	}

	keepalive() {
		for (const session of this.sessions) session.connection.send("ping", {})
	}
}

type TreeLayout = { elementId: string; geometry: CircularGeometry }

export class GuestTreeDrawing {
	private layout: TreeLayout | null = null
	private colors?: string
	private refreshTail = Promise.resolve()
	private publishing = false
	private dirty = false
	private timer?: NodeJS.Timeout
	private stopped = false
	readonly queue = new ExclusiveGuestQueue(() => {
		this.colors = undefined
		this.publish()
	})

	constructor(
		private db: Db,
		private bus: Bus,
		private log: (error: unknown) => void,
	) {}

	// Serialize configuration reads so an older read cannot re-enable a disabled app.
	refresh() {
		const work = this.refreshTail.then(async () => {
			const c = collections(this.db)
			const settings =
				(await c.settings.findOne({ _id: "general" })) ?? defaultGeneralSettings
			const element =
				settings.guestMode !== "off" && settings.treeElementId
					? await c.elements.findOne({ _id: settings.treeElementId })
					: null
			const next = element?.geometry
				? { elementId: element.id, geometry: element.geometry }
				: null

			if (JSON.stringify(next) !== JSON.stringify(this.layout)) {
				this.layout = next
				this.queue.clear("The tree is taking a break. Tap Begin when it is ready again.")
			}

			return settings
		})

		this.refreshTail = work.then(
			() => {},
			() => {},
		)

		return work
	}

	start() {
		let checking = false

		this.timer = setInterval(() => {
			this.queue.expire()
			this.queue.keepalive()

			if (checking || !this.queue.active) return

			checking = true
			void this.refresh()
				.then(() => {
					if (this.queue.active) this.publish()
				})
				.catch((error) => {
					this.log(error)
					this.layout = null
					this.queue.clear("The tree lost its connection. Please try again.")
				})
				.finally(() => {
					checking = false
				})
		}, 2000)
	}

	async begin(response: ServerResponse, open: () => void) {
		const settings = await this.refresh()
		this.queue.expire()

		if (settings.guestMode === "off") fault(403, "Guest play is turned off right now.")

		if (!this.layout) fault(409, "The tree is getting ready. Please try again later.")

		if (this.bus.client && !this.bus.client.connected)
			fault(503, "The tree lost its connection. Please try again.")

		if (this.stopped || this.queue.full) fault(503, "The line is full. Please try again soon.")

		if (response.destroyed) return

		open()
		response.on("error", () => response.destroy())

		const hash = this.queue.join(
			{
				send(event, data) {
					if (!response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
						response.destroy()
				},
				close() {
					response.end()
				},
			},
			{ geometry: this.layout.geometry },
		)

		response.once("close", () => this.queue.remove(hash))
	}

	paint(hash: string, colors: string) {
		const session = this.queue.require(hash)

		if (session !== this.queue.active || !this.layout)
			fault(409, "Wait until it is your turn to draw.")

		if (this.bus.client && !this.bus.client.connected)
			fault(503, "The tree lost its connection. Please try again.")

		const { columns, levels } = this.layout.geometry

		if (colors.length !== columns * levels * 6)
			fault(400, "Drawing must match the tree's logical pixel count.")

		const now = Date.now()

		if (now - session.lastPaint < 40) fault(429, "Drawing updates are arriving too quickly.")

		session.lastSeen = now
		session.lastPaint = now
		this.colors = colors
		this.publish()
	}

	private publish() {
		this.dirty = true

		if (this.publishing) return

		this.publishing = true
		void (async () => {
			while (this.dirty) {
				this.dirty = false

				if (this.bus.client && !this.bus.client.connected) continue

				const drawing: GuestDrawing | null =
					this.layout && this.queue.active
						? {
								...this.layout,
								colors: this.colors,
								expiresAt: Date.now() + drawingLeaseMs,
							}
						: null

				await this.bus.publish(topics.showCommand, { type: "guestDrawing", drawing })
			}
		})()
			.catch(this.log)
			.finally(() => {
				this.publishing = false

				if (this.dirty) this.publish()
			})
	}

	close() {
		this.stopped = true
		clearInterval(this.timer)
		this.queue.clear("Guest play is restarting. Please try again.")
	}
}

function guestHash(req: FastifyRequest) {
	const value = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]

	if (!value) fault(401, "Guest turn credential required")

	return tokenHash(value)
}

export function registerTreeDrawing(app: FastifyInstance, tree: GuestTreeDrawing) {
	const path = "/v1/guest/tree-drawing"
	const ok = { response: { 200: Type.Object({ ok: Type.Boolean() }) } }

	app.post(
		`${path}/session`,
		{
			config: { guest: true, rateLimit: { max: 60, timeWindow: 60000 } },
		},
		async (_req, reply) => {
			await tree.begin(reply.raw, () => {
				reply.hijack()
				reply.raw.writeHead(200, {
					"content-type": "text/event-stream",
					"cache-control": "no-store, no-transform",
					"x-accel-buffering": "no",
				})
			})
		},
	)

	app.post(`${path}/heartbeat`, { config: { guest: true }, schema: ok }, async (req) => {
		tree.queue.require(guestHash(req)).lastSeen = Date.now()

		return { ok: true }
	})

	app.delete(`${path}/session`, { config: { guest: true }, schema: ok }, async (req) => {
		const hash = guestHash(req)

		tree.queue.require(hash)
		tree.queue.remove(hash)

		return { ok: true }
	})

	app.put(
		`${path}/drawing`,
		{
			config: { guest: true },
			schema: {
				...ok,
				body: Type.Object({ colors: DrawingColorsSchema }, { additionalProperties: false }),
			},
		},
		async (req) => {
			tree.paint(guestHash(req), (req.body as { colors: string }).colors)

			return { ok: true }
		},
	)
}
