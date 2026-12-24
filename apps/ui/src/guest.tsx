import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react"
import type { CircularGeometry, GuestTurn } from "@lightshow/models"
import "./guest.css"

const treePath = "/v1/guest/tree-drawing"

type Stage = "ready" | "joining" | "waiting" | "drawing"

type TurnConnection = { controller: AbortController; token?: string }

async function guestRequest(
	path: string,
	method: string,
	token: string,
	body?: unknown,
	signal?: AbortSignal,
) {
	const response = await fetch(treePath + path, {
		method,
		credentials: "omit",
		headers: {
			authorization: `Bearer ${token}`,
			...(body === undefined ? {} : { "content-type": "application/json" }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
		signal,
	})

	if (!response.ok) {
		const error = await response.json().catch(() => ({}))

		throw new Error(error.message ?? "The tree lost its connection. Please try again.")
	}
}

function useTreeTurn() {
	const [stage, setStage] = useState<Stage>("ready")
	const [position, setPosition] = useState(0)
	const [geometry, setGeometry] = useState<CircularGeometry | null>(null)
	const [message, setMessage] = useState("")
	const connection = useRef<TurnConnection | null>(null)

	const release = useCallback((notice = "") => {
		const current = connection.current

		connection.current = null
		current?.controller.abort()

		if (current?.token) {
			void fetch(treePath + "/session", {
				method: "DELETE",
				credentials: "omit",
				headers: { authorization: `Bearer ${current.token}` },
				keepalive: true,
			}).catch(() => {})
		}

		setStage("ready")
		setGeometry(null)
		setMessage(notice)
	}, [])

	useEffect(() => {
		const onPageHide = () => release()
		const heartbeat = setInterval(() => {
			const current = connection.current

			if (!current?.token) return

			void guestRequest(
				"/heartbeat",
				"POST",
				current.token,
				undefined,
				current.controller.signal,
			).catch((error) => {
				if (connection.current === current) release(error.message)
			})
		}, 4000)

		window.addEventListener("pagehide", onPageHide)

		return () => {
			clearInterval(heartbeat)
			window.removeEventListener("pagehide", onPageHide)
			release()
		}
	}, [release])

	async function begin() {
		if (connection.current) return

		const current: TurnConnection = { controller: new AbortController() }

		connection.current = current
		setStage("joining")
		setMessage("")

		try {
			const response = await fetch(treePath + "/session", {
				method: "POST",
				credentials: "omit",
				headers: { accept: "text/event-stream" },
				signal: current.controller.signal,
			})

			if (!response.ok || !response.body) {
				const error = await response.json().catch(() => ({}))

				throw new Error(error.message ?? "The tree is unavailable right now.")
			}

			const reader = response.body.getReader()
			const decoder = new TextDecoder()
			let buffer = ""

			while (connection.current === current) {
				const { value, done } = await reader.read()

				if (done) break

				buffer += decoder.decode(value, { stream: true })
				let end = buffer.indexOf("\n\n")

				while (end >= 0 && connection.current === current) {
					const lines = buffer.slice(0, end).split("\n")
					const event = lines.find((line) => line.startsWith("event: "))?.slice(7)
					const data = lines.find((line) => line.startsWith("data: "))?.slice(6)

					buffer = buffer.slice(end + 2)
					end = buffer.indexOf("\n\n")

					if (!data) continue

					if (event === "session") {
						const session = JSON.parse(data) as {
							token: string
							geometry: CircularGeometry
						}

						current.token = session.token
						setGeometry(session.geometry)
					} else if (event === "turn") {
						const turn = JSON.parse(data) as GuestTurn

						setStage(turn.status)

						if (turn.status === "waiting") setPosition(turn.position)
					} else if (event === "ended") {
						release(JSON.parse(data).message)
					}
				}
			}

			if (connection.current === current)
				release("Your connection ended. Tap Begin to play again!")
		} catch (error) {
			if (connection.current === current) release((error as Error).message)
		}
	}

	const send = useCallback(
		async (colors: string) => {
			const current = connection.current

			if (!current?.token) return

			try {
				await guestRequest(
					"/drawing",
					"PUT",
					current.token,
					{ colors },
					current.controller.signal,
				)
			} catch (error) {
				if (connection.current === current) release((error as Error).message)
			}
		},
		[release],
	)

	return { stage, position, geometry, message, begin, release, send }
}

const palette = [
	{ name: "Red", color: "#ff0000" },
	{ name: "Orange", color: "#ff8000" },
	{ name: "Yellow", color: "#ffff00" },
	{ name: "Green", color: "#00ff00" },
	{ name: "Blue", color: "#0000ff" },
	{ name: "Purple", color: "#800080" },
	{ name: "Pink", color: "#ff0080" },
	{ name: "White", color: "#ffffff" },
]

const width = 600

const height = 620

const top = 92

const bottom = 548

const halfWidth = 248

type Point = { x: number; y: number }

function treePoints({ columns, levels }: CircularGeometry): Point[] {
	return Array.from({ length: columns * levels }, (_, index) => {
		const column = Math.floor(index / levels)
		const level = index % levels
		const fraction = levels === 1 ? 0.5 : level / (levels - 1)
		const spread = 12 + (halfWidth - 24) * (1 - fraction)

		return {
			x: width / 2 + spread * ((2 * column) / (columns - 1) - 1),
			y: bottom - 15 - (bottom - top - 30) * fraction,
		}
	})
}

function drawTree(
	ctx: CanvasRenderingContext2D,
	points: Point[],
	colors: string[],
	geometry: CircularGeometry,
) {
	ctx.clearRect(0, 0, width, height)

	// The canvas is an unwrapped view of the cone, including all of its clockwise strings.
	ctx.fillStyle = "#b47848"
	ctx.beginPath()
	ctx.roundRect(width / 2 - 26, bottom - 12, 52, 53, 8)
	ctx.fill()

	const gradient = ctx.createLinearGradient(50, 80, 555, 550)

	gradient.addColorStop(0, "#285e45")
	gradient.addColorStop(0.5, "#174c3b")
	gradient.addColorStop(1, "#0b342b")
	ctx.fillStyle = gradient
	ctx.strokeStyle = "#498a67"
	ctx.lineWidth = 3
	ctx.beginPath()
	ctx.moveTo(width / 2, top - 21)
	ctx.lineTo(width / 2 + halfWidth, bottom - 10)
	ctx.quadraticCurveTo(width / 2, bottom + 15, width / 2 - halfWidth, bottom - 10)
	ctx.closePath()
	ctx.fill()
	ctx.stroke()

	for (const fraction of [0.28, 0.53, 0.77]) {
		const y = top + (bottom - top) * fraction
		const spread = halfWidth * fraction

		ctx.beginPath()
		ctx.moveTo(width / 2 - spread, y)
		ctx.quadraticCurveTo(width / 2, y + 25, width / 2 + spread, y)
		ctx.strokeStyle = "#73b28b33"
		ctx.stroke()
	}

	const radius = Math.max(1, Math.min(7, 210 / geometry.columns, 180 / geometry.levels))

	for (let i = 0; i < points.length; i++) {
		const { x, y } = points[i]!
		const color = colors[i]!

		ctx.beginPath()
		ctx.arc(x, y, radius, 0, Math.PI * 2)
		ctx.fillStyle = color === "000000" ? "#559072" : `#${color}`
		ctx.fill()
	}

	// Decorative topper is outside the paintable light grid.
	ctx.beginPath()
	for (let i = 0; i < 10; i++) {
		const angle = (i * Math.PI) / 5 - Math.PI / 2
		const r = i % 2 === 0 ? 31 : 13
		const x = width / 2 + Math.cos(angle) * r
		const y = 46 + Math.sin(angle) * r

		if (i === 0) ctx.moveTo(x, y)
		else ctx.lineTo(x, y)
	}
	ctx.closePath()
	ctx.fillStyle = "#ffd86c"
	ctx.fill()
}

function distanceToStroke(point: Point, start: Point, end: Point) {
	const dx = end.x - start.x
	const dy = end.y - start.y
	const length = dx * dx + dy * dy
	const t = length
		? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / length))
		: 0

	return Math.hypot(point.x - start.x - t * dx, point.y - start.y - t * dy)
}

function TreeCanvas({
	geometry,
	send,
}: {
	geometry: CircularGeometry
	send: (colors: string) => Promise<void>
}) {
	const points = useMemo(() => treePoints(geometry), [geometry])
	const colors = useRef<string[]>(Array(points.length).fill("000000"))
	const canvas = useRef<HTMLCanvasElement>(null)
	const frame = useRef(0)
	const dirty = useRef(false)
	const stroke = useRef<{ pointer: number; point: Point } | null>(null)
	const [color, setColor] = useState(palette[0]!.color)
	const [brush, setBrush] = useState(28)

	const redraw = useCallback(() => {
		if (frame.current) return

		frame.current = requestAnimationFrame(() => {
			frame.current = 0

			const ctx = canvas.current?.getContext("2d")

			if (ctx) drawTree(ctx, points, colors.current, geometry)
		})
	}, [points, geometry])

	useEffect(() => {
		redraw()

		let sending = false
		const timer = setInterval(() => {
			if (!dirty.current || sending) return

			dirty.current = false
			sending = true
			void send(colors.current.join("")).finally(() => {
				sending = false
			})
		}, 100)

		return () => {
			clearInterval(timer)
			cancelAnimationFrame(frame.current)
			frame.current = 0
		}
	}, [redraw, send])

	function pointerPoint(event: PointerEvent<HTMLCanvasElement>): Point {
		const rect = event.currentTarget.getBoundingClientRect()

		return {
			x: ((event.clientX - rect.left) * width) / rect.width,
			y: ((event.clientY - rect.top) * height) / rect.height,
		}
	}

	function paint(start: Point, end: Point) {
		const selected = color.slice(1)
		let changed = false
		let nearest = 0
		let nearestDistance = Infinity

		for (let i = 0; i < points.length; i++) {
			const distance = distanceToStroke(points[i]!, start, end)

			if (distance < nearestDistance) {
				nearest = i
				nearestDistance = distance
			}

			if (colors.current[i] !== selected && distance <= brush) {
				colors.current[i] = selected
				changed = true
			}
		}

		// Sparse layouts still respond to touches between lights inside the tree.
		const spread = (halfWidth * (end.y - (top - 21))) / (bottom - 10 - (top - 21))

		if (
			nearestDistance > brush &&
			end.y <= bottom - 10 &&
			Math.abs(end.x - width / 2) < spread &&
			colors.current[nearest] !== selected
		) {
			colors.current[nearest] = selected
			changed = true
		}

		if (changed) {
			dirty.current = true
			redraw()
		}
	}

	return (
		<div className="guest-paint-layout">
			<div className="guest-canvas-wrap">
				<canvas
					ref={canvas}
					width={width}
					height={height}
					aria-label="Christmas tree drawing canvas. Drag over the lights to color them."
					onPointerDown={(event) => {
						if (stroke.current || event.button !== 0) return

						const point = pointerPoint(event)

						event.currentTarget.setPointerCapture(event.pointerId)
						stroke.current = { pointer: event.pointerId, point }
						paint(point, point)
					}}
					onPointerMove={(event) => {
						const previous = stroke.current

						if (!previous || previous.pointer !== event.pointerId) return

						const point = pointerPoint(event)

						paint(previous.point, point)
						previous.point = point
					}}
					onPointerUp={(event) => {
						if (stroke.current?.pointer !== event.pointerId) return

						paint(stroke.current.point, pointerPoint(event))
						stroke.current = null
					}}
					onLostPointerCapture={() => {
						stroke.current = null
					}}
					onPointerCancel={() => {
						stroke.current = null
					}}
				/>
			</div>
			<div className="guest-toolbox">
				<h2>Pick a color</h2>
				<div className="guest-palette">
					{palette.map((swatch) => (
						<button
							key={swatch.name}
							className="guest-swatch"
							style={{ background: swatch.color }}
							aria-label={swatch.name}
							aria-pressed={color === swatch.color}
							onClick={() => setColor(swatch.color)}
						>
							{color === swatch.color ? "✓" : ""}
						</button>
					))}
					<label className="guest-custom-color" title="Choose any color">
						<input
							type="color"
							aria-label="Custom color"
							value={color}
							onChange={(event) => setColor(event.target.value)}
						/>
						<span>+</span>
					</label>
				</div>
				<div className="guest-brushes" aria-label="Brush size">
					<button aria-pressed={brush === 28} onClick={() => setBrush(28)}>
						<span className="guest-brush-dot" /> Small
					</button>
					<button aria-pressed={brush === 52} onClick={() => setBrush(52)}>
						<span className="guest-brush-dot large" /> Big
					</button>
				</div>
				<div className="guest-tools">
					<button aria-pressed={color === "#000000"} onClick={() => setColor("#000000")}>
						Eraser
					</button>
					<button
						onClick={() => {
							colors.current.fill("000000")
							dirty.current = true
							redraw()
						}}
					>
						Clear tree
					</button>
				</div>
			</div>
		</div>
	)
}

function TreeDrawing({ back }: { back: () => void }) {
	const turn = useTreeTurn()
	const active = turn.stage === "drawing" && turn.geometry
	const waiting = turn.stage === "waiting"

	return (
		<section className="guest-app-page">
			<div className="guest-page-controls">
				<button
					className="guest-back"
					onClick={() => {
						turn.release()
						back()
					}}
				>
					← All apps
				</button>
				{active && (
					<button
						className="guest-stop"
						onClick={() => turn.release("Great artwork! Thanks for playing.")}
					>
						Stop drawing
					</button>
				)}
			</div>
			{active ? (
				<>
					<div className="guest-paint-heading">
						<h1>It's your turn!</h1>
						<p>Paint the tree and watch the real lights change.</p>
					</div>
					<TreeCanvas geometry={turn.geometry!} send={turn.send} />
				</>
			) : (
				<div className="guest-welcome-card">
					<div className="guest-tree-emoji" aria-hidden="true">
						🎄
					</div>
					{waiting ? (
						<>
							<h1>You're in line!</h1>
							<p role="status">
								{turn.position === 1
									? "You're next!"
									: `${turn.position} people are ahead of you.`}{" "}
								Keep this page open. We'll let you know when it's your turn.
							</p>
							<button className="guest-secondary" onClick={() => turn.release()}>
								Leave line
							</button>
						</>
					) : (
						<>
							<h1>Draw the tree</h1>
							<p>
								Choose your favorite colors and bring the real Christmas tree to
								life. Everyone gets a turn!
							</p>
							{turn.message && (
								<p className="guest-notice" role="status">
									{turn.message}
								</p>
							)}
							<button
								className="guest-primary"
								disabled={turn.stage === "joining"}
								onClick={() => void turn.begin()}
							>
								{turn.stage === "joining" ? "Joining…" : "Begin!"}
							</button>
						</>
					)}
				</div>
			)}
		</section>
	)
}

// Adding another guest app only requires a new descriptor and its own session UI.
const guestApps = [
	{
		id: "tree-drawing",
		name: "Draw the tree",
		description: "Paint the Christmas tree with real lights!",
		icon: "🎄",
		Component: TreeDrawing,
	},
]

export function GuestHome() {
	const [selected, setSelected] = useState<string | null>(null)
	const app = guestApps.find((item) => item.id === selected)

	return (
		<main className="guest">
			<div className="guest-brand-bar">
				<a href="/" className="guest-brand">
					<span aria-hidden="true">✳</span> Lightshow
				</a>
				<a className="guest-admin" href="/admin">
					Admin
				</a>
			</div>
			{app ? (
				<app.Component back={() => setSelected(null)} />
			) : (
				<div className="guest-home">
					<div className="guest-home-heading">
						<h1>
							Let's light
							<br />
							up the night!
						</h1>
						<p>Pick a game and play with the real lights.</p>
					</div>
					<div className="guest-app-grid">
						{guestApps.map((item) => (
							<button
								key={item.id}
								className="guest-app-card"
								onClick={() => setSelected(item.id)}
							>
								<span className="guest-card-icon" aria-hidden="true">
									{item.icon}
								</span>
								<span className="guest-card-copy">
									<strong>{item.name}</strong>
									<span>{item.description}</span>
									<span className="guest-card-action">Let's play →</span>
								</span>
							</button>
						))}
					</div>
				</div>
			)}
		</main>
	)
}
