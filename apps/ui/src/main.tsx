import { useEffect, useState, type FormEvent, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import {
	generateCircularLayout,
	defaultGeneralSettings,
	requiresCircularGeometry,
	auroraDurationMs,
	spiralDefaults,
	type CircularLayoutInput,
} from "@lightshow/models"
import type {
	Device,
	DeviceStatus,
	Element,
	Scene,
	DesiredShow,
	ConfigInput,
	Override,
	Effect,
	GeneralSettings,
} from "@lightshow/models"
import "./style.css"
import { GuestHome } from "./guest.js"

async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
	const r = await fetch("/v1" + path, {
		method,
		credentials: "same-origin",
		headers: body === undefined ? {} : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	})

	if (!r.ok) {
		const error = await r.json().catch(() => ({ message: r.statusText }))

		throw new Error(error.message ?? r.statusText)
	}

	return r.json() as Promise<T>
}

type Snapshot = {
	devices: Device[]
	statuses: DeviceStatus[]
	elements: Element[]
	scenes: Scene[]
	show: DesiredShow | null
	settings: GeneralSettings
}

const empty: Snapshot = {
	devices: [],
	statuses: [],
	elements: [],
	scenes: [],
	show: null,
	settings: defaultGeneralSettings,
}

const pages = [
	"Dashboard",
	"Devices",
	"Elements",
	"Scenes",
	"Lighting debugger",
	"General",
	"Access",
] as const

function Panel({
	title,
	children,
	action,
}: {
	title: string
	children: ReactNode
	action?: ReactNode
}) {
	return (
		<section className="panel">
			<div className="panel-heading">
				<h2>{title}</h2>
				{action}
			</div>
			{children}
		</section>
	)
}

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<label className="field">
			<span>{label}</span>
			{children}
		</label>
	)
}

function App() {
	const [authenticated, setAuthenticated] = useState<boolean | null>(null)
	const [password, setPassword] = useState("")
	const [error, setError] = useState("")
	const [notice, setNotice] = useState("")
	const [page, setPage] = useState<(typeof pages)[number]>("Dashboard")
	const [snapshot, setSnapshot] = useState<Snapshot>(empty)
	const [connected, setConnected] = useState(false)
	const [now, setNow] = useState(Date.now())
	const run = async (work: () => Promise<unknown>, success = "Saved") => {
		setError("")
		setNotice("")

		try {
			await work()
			await load()
			setNotice(success)
		} catch (e) {
			setError((e as Error).message)
		}
	}

	async function load() {
		const [devices, statuses, elements, scenes, show, settings] = await Promise.all([
			api<Device[]>("/devices"),
			api<DeviceStatus[]>("/status"),
			api<Element[]>("/elements"),
			api<Scene[]>("/scenes"),
			api<DesiredShow>("/show"),
			api<GeneralSettings>("/settings"),
		])

		setSnapshot({ devices, statuses, elements, scenes, show, settings })
	}

	useEffect(() => {
		void api("/auth/session")
			.then(() => setAuthenticated(true))
			.catch(() => setAuthenticated(false))
	}, [])

	useEffect(() => {
		if (!authenticated) return

		void load().catch((e) => setError(e.message))

		const stream = new EventSource("/v1/events")

		stream.onopen = () => setConnected(true)

		stream.onerror = () => {
			setConnected(false)
			void api("/auth/session").catch(() => setAuthenticated(false))
		}

		stream.addEventListener("snapshot", (event) =>
			setSnapshot(JSON.parse((event as MessageEvent).data)),
		)

		for (const name of ["device", "configuration", "show"])
			stream.addEventListener(name, () => void load().catch((e) => setError(e.message)))

		stream.addEventListener("status", (event) => {
			const value = JSON.parse((event as MessageEvent).data) as DeviceStatus

			setSnapshot((s) => ({
				...s,
				statuses: [...s.statuses.filter((d) => d.deviceId !== value.deviceId), value],
			}))
		})

		const clock = setInterval(() => setNow(Date.now()), 1000)

		return () => {
			stream.close()
			clearInterval(clock)
		}
	}, [authenticated])

	const login = (event: FormEvent) => {
		event.preventDefault()

		void run(async () => {
			await api("/auth/login", "POST", { password })
			setPassword("")
			setAuthenticated(true)
		}, "Signed in")
	}

	if (authenticated === null)
		return (
			<main className="login">
				<p>Connecting to Lightshow…</p>
			</main>
		)

	if (!authenticated)
		return (
			<main className="login">
				<form onSubmit={login} className="login-card">
					<div className="brand-mark">✳</div>
					<p className="eyebrow">YARD CONTROL SYSTEM</p>
					<h1>Lightshow</h1>
					<p className="muted">Sign in to bring your yard to life.</p>
					<Field label="Administrator password">
						<input
							autoFocus
							type="password"
							autoComplete="current-password"
							value={password}
							onChange={(e) => setPassword(e.target.value)}
							required
						/>
					</Field>
					{error && (
						<p role="alert" className="error">
							{error}
						</p>
					)}
					<button className="primary" type="submit">
						Sign in →
					</button>
					<p className="fine">
						<a href="/">← Guest apps</a>
					</p>
				</form>
			</main>
		)

	const statusFor = (id: string) => snapshot.statuses.find((s) => s.deviceId === id)
	const health = (s?: DeviceStatus) =>
		!s || now - Date.parse(s.lastSeen) > 20000
			? "offline"
			: now - Date.parse(s.lastSeen) > 10000 || s.lastError || s.freeHeap < 20000
				? "warning"
				: "healthy"
	const active = snapshot.scenes.find((s) => s.id === snapshot.show?.sceneId)

	return (
		<div className="shell">
			<aside>
				<a className="brand" href="#" onClick={() => setPage("Dashboard")}>
					<span className="brand-mark">✳</span> Lightshow
					<span className="version">01</span>
				</a>
				<p className="nav-label">WORKSPACE</p>
				<nav>
					{pages.map((p, i) => (
						<button
							key={p}
							className={page === p ? "selected" : ""}
							onClick={() => {
								setPage(p)
								setNotice("")
								setError("")
							}}
						>
							<span className="nav-icon">
								{["◫", "▣", "⌁", "◉", "⌘", "⚙", "⚿"][i]}
							</span>
							{p}
						</button>
					))}
				</nav>
				<div className="sidebar-footer">
					<a href="/">Open guest apps ↗</a>
					<br />
					<span className={"dot " + (connected ? "healthy" : "warning")} />
					{connected ? "Live connection" : "Reconnecting…"}
					<small>LOCAL NETWORK · OFFLINE READY</small>
				</div>
			</aside>
			<main className="workspace">
				<header>
					<div>
						<p className="eyebrow">LIGHTSHOW / CONTROL ROOM</p>
						<h1>{page}</h1>
					</div>
					<button
						onClick={() =>
							void api("/auth/logout", "POST")
								.then(() => {
									setAuthenticated(false)
									setError("")
								})
								.catch((e) => setError(e.message))
						}
					>
						Sign out ↗
					</button>
				</header>
				{error && (
					<div className="alert error" role="alert">
						{error}
					</div>
				)}
				{notice && (
					<div className="alert notice" role="status">
						{notice}
					</div>
				)}
				{page === "Dashboard" && (
					<>
						<div className="intro">
							<div>
								<h2>Your yard, at a glance.</h2>
								<p className="muted">
									Live diagnostics and lighting across every controller.
								</p>
							</div>
							<span className="pill">
								<span className="dot healthy" /> {active?.name ?? "No active scene"}
							</span>
						</div>
						<div className="stats">
							<div>
								<span>CONTROLLERS</span>
								<strong>
									{snapshot.devices.length.toString().padStart(2, "0")}
								</strong>
								<small>
									{
										snapshot.devices.filter(
											(d) => health(statusFor(d.deviceId)) === "healthy",
										).length
									}{" "}
									healthy right now
								</small>
							</div>
							<div>
								<span>PHYSICAL PIXELS</span>
								<strong>
									{snapshot.devices
										.reduce(
											(n, d) =>
												n +
												d.config.outputs.reduce(
													(m, o) => m + o.pixelCount,
													0,
												),
											0,
										)
										.toLocaleString()}
								</strong>
								<small>
									Across{" "}
									{snapshot.devices.reduce(
										(n, d) => n + d.config.outputs.length,
										0,
									)}{" "}
									outputs
								</small>
							</div>
							<div>
								<span>LOGICAL ELEMENTS</span>
								<strong>
									{snapshot.elements.length.toString().padStart(2, "0")}
								</strong>
								<small>One canvas, distributed</small>
							</div>
							<div>
								<span>ACTIVE SCENE</span>
								<strong className="scene-name">{active?.name ?? "Standby"}</strong>
								<small>
									{snapshot.show?.overrides.length ?? 0} debugger overrides
								</small>
							</div>
						</div>
						<Panel
							title="Controller overview"
							action={<span className="muted small">Updates every 5 seconds</span>}
						>
							{!snapshot.devices.length ? (
								<div className="empty">
									<span>▣</span>
									<h3>Your first light starts here.</h3>
									<p>
										Open Access to create an enrollment credential, then start a
										simulator or flash a controller.
									</p>
									<button onClick={() => setPage("Access")}>
										Enroll a controller →
									</button>
								</div>
							) : (
								<div className="table-wrap">
									<table>
										<thead>
											<tr>
												{[
													"Controller",
													"Status",
													"Network",
													"Heartbeat",
													"DDP / LED FPS",
													"Free memory",
													"Mode",
												].map((h) => (
													<th key={h}>{h}</th>
												))}
											</tr>
										</thead>
										<tbody>
											{snapshot.devices.map((d) => {
												const s = statusFor(d.deviceId)

												return (
													<tr key={d.deviceId}>
														<td>
															<strong>{d.name}</strong>
															<small>
																{d.deviceId} ·{" "}
																{s?.firmwareVersion ??
																	d.config.hardware.board}
															</small>
														</td>
														<td>
															<span className={"badge " + health(s)}>
																{health(s)}
															</span>
															{s?.lastError && (
																<small>{s.lastError}</small>
															)}
														</td>
														<td>
															{s?.network.ip ?? "—"}
															<small>
																{d.config.hardware.networkType}
															</small>
														</td>
														<td>
															{s
																? `${Math.max(0, Math.floor((now - Date.parse(s.lastSeen)) / 1000))}s ago`
																: "Awaiting boot"}
														</td>
														<td className="mono">
															{s?.ddpFps.toFixed(1) ?? "—"} /{" "}
															{s?.ledFps.toFixed(1) ?? "—"}
														</td>
														<td>
															{s
																? `${Math.round(s.freeHeap / 1024)} KB`
																: "—"}
														</td>
														<td>{s?.mode ?? d.config.mode}</td>
													</tr>
												)
											})}
										</tbody>
									</table>
								</div>
							)}
						</Panel>
						<div className="footer-note">
							✳ Built for the nights worth remembering.
							<span>PRIVATE · LOCAL · YOURS</span>
						</div>
					</>
				)}
				{page === "Devices" && <Devices snapshot={snapshot} run={run} />}
				{page === "Elements" && <Elements snapshot={snapshot} run={run} />}
				{page === "Scenes" && <Scenes snapshot={snapshot} run={run} />}
				{page === "Lighting debugger" && <Debugger snapshot={snapshot} run={run} />}
				{page === "General" && <General snapshot={snapshot} run={run} />}
				{page === "Access" && <Access run={run} />}
			</main>
		</div>
	)
}

type Work = {
	snapshot: Snapshot
	run: (work: () => Promise<unknown>, success?: string) => Promise<void>
}

function General({ snapshot, run }: Work) {
	const { guestMode, treeElementId } = snapshot.settings
	const [draft, setDraft] = useState<GeneralSettings>({ guestMode, treeElementId })

	useEffect(() => setDraft({ guestMode, treeElementId }), [guestMode, treeElementId])

	return (
		<Panel title="Guest interaction">
			<p className="muted">
				Let guests play with the lights from the home page. Guest interaction controls the
				selected tree while other elements continue their animations.
			</p>
			<Field label="Guest interaction mode">
				<select
					value={draft.guestMode}
					onChange={(e) =>
						setDraft({
							...draft,
							guestMode: e.target.value as GeneralSettings["guestMode"],
						})
					}
				>
					<option value="off">Off — normal animations</option>
					<option value="on">On — waiting for guests</option>
					<option value="auto">Auto — animations between turns</option>
				</select>
			</Field>
			<Field label="Christmas tree element">
				<select
					value={draft.treeElementId ?? ""}
					onChange={(e) => setDraft({ ...draft, treeElementId: e.target.value || null })}
				>
					<option value="">Select an element with circular geometry</option>
					{snapshot.elements
						.filter((element) => element.geometry)
						.map((element) => (
							<option key={element.id} value={element.id}>
								{element.name} ({element.pixelCount} lights)
							</option>
						))}
				</select>
			</Field>
			<p className="muted small">
				On keeps the tree dark until a guest starts drawing. Auto restores the scene when
				the waiting line is empty. Off immediately ends all guest turns.
			</p>
			<button
				className="primary"
				disabled={draft.guestMode !== "off" && !draft.treeElementId}
				onClick={() => void run(() => api("/settings", "PUT", draft))}
			>
				Save settings
			</button>
		</Panel>
	)
}

function Devices({ snapshot, run }: Work) {
	const [id, setId] = useState("")
	const [draft, setDraft] = useState<ConfigInput | null>(null)
	const [name, setName] = useState("")
	const [version, setVersion] = useState(0)
	const device = snapshot.devices.find((d) => d.deviceId === id)
	const choose = (d: Device) => {
		setId(d.deviceId)

		const { deviceId: _, configVersion, ...config } = d.config

		setDraft(structuredClone(config))
		setVersion(configVersion)
		setName(d.name)
	}

	return (
		<>
			<p className="muted">
				Configure physical outputs and the permitted DDP sources for each controller.
			</p>
			<div className="resource-tabs">
				{snapshot.devices.map((d) => (
					<button
						className={d.deviceId === id ? "selected" : ""}
						key={d.deviceId}
						onClick={() => choose(d)}
					>
						{d.name} <code>{d.deviceId}</code>
					</button>
				))}
			</div>
			{!draft ? (
				<Panel title="Choose a controller">
					<p className="empty">
						Select a device above. New devices appear after enrollment.
					</p>
				</Panel>
			) : (
				<Panel title={id + " · " + draft.hardware.board}>
					<form
						key={id + version}
						onSubmit={(e) => {
							e.preventDefault()

							void run(async () => {
								const updated = await api<Device>("/devices/" + id, "PATCH", {
									name,
									config: draft,
									expectedVersion: version,
								})

								choose(updated)
							}, "Configuration saved. Controller will fetch the new version.")
						}}
					>
						<div className="form-grid">
							<Field label="Display name">
								<input
									value={name}
									onChange={(e) => setName(e.target.value)}
									required
								/>
							</Field>
							<Field label="Operating mode">
								<select
									value={draft.mode}
									onChange={(e) =>
										setDraft({
											...draft,
											mode: e.target.value as ConfigInput["mode"],
										})
									}
								>
									<option value="listening">Listening · central renderer</option>
									<option value="local">Local · rainbow fallback</option>
								</select>
							</Field>
							<Field label="Permitted DDP source IPv4 addresses (comma separated)">
								<input
									defaultValue={draft.ddp.allowedSources.join(", ")}
									onBlur={(e) =>
										setDraft({
											...draft,
											ddp: {
												...draft.ddp,
												allowedSources: e.target.value
													.split(",")
													.map((s) => s.trim())
													.filter(Boolean),
											},
										})
									}
									placeholder="192.168.1.10"
								/>
							</Field>
							<Field label="DDP timeout (milliseconds)">
								<input
									type="number"
									min="1000"
									max="60000"
									value={draft.ddp.timeoutMs}
									onChange={(e) =>
										setDraft({
											...draft,
											ddp: {
												...draft.ddp,
												timeoutMs: Number(e.target.value),
											},
										})
									}
								/>
							</Field>
							<Field label="DDP UDP port">
								<input
									type="number"
									min="1024"
									max="65535"
									value={draft.ddp.port}
									onChange={(e) =>
										setDraft({
											...draft,
											ddp: { ...draft.ddp, port: Number(e.target.value) },
										})
									}
								/>
							</Field>
						</div>
						<h3>Physical outputs</h3>
						{draft.outputs.map((out, i) => (
							<div className="output-row" key={i}>
								<Field label={"Output " + i + " · GPIO"}>
									<input
										type="number"
										value={out.gpio}
										onChange={(e) =>
											setDraft({
												...draft,
												outputs: draft.outputs.map((o, n) =>
													n === i
														? { ...o, gpio: Number(e.target.value) }
														: o,
												),
											})
										}
									/>
								</Field>
								<Field label="Pixels">
									<input
										type="number"
										min="1"
										max="2048"
										value={out.pixelCount}
										onChange={(e) =>
											setDraft({
												...draft,
												outputs: draft.outputs.map((o, n) =>
													n === i
														? {
																...o,
																pixelCount: Number(e.target.value),
															}
														: o,
												),
											})
										}
									/>
								</Field>
								<Field label="Color order">
									<select
										value={out.colorOrder}
										onChange={(e) =>
											setDraft({
												...draft,
												outputs: draft.outputs.map((o, n) =>
													n === i
														? {
																...o,
																colorOrder: e.target
																	.value as typeof o.colorOrder,
															}
														: o,
												),
											})
										}
									>
										{["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"].map((c) => (
											<option key={c}>{c}</option>
										))}
									</select>
								</Field>
								<button
									type="button"
									disabled={draft.outputs.length === 1}
									onClick={() =>
										setDraft({
											...draft,
											outputs: draft.outputs.filter((_, n) => n !== i),
										})
									}
								>
									Remove
								</button>
							</div>
						))}
						<div className="actions">
							<button
								type="button"
								disabled={draft.outputs.length >= 4}
								onClick={() =>
									setDraft({
										...draft,
										outputs: [
											...draft.outputs,
											{
												id: Math.max(...draft.outputs.map((o) => o.id)) + 1,
												gpio: 14,
												chipset: "WS2811",
												pixelCount: 100,
												colorOrder: "GRB",
											},
										],
									})
								}
							>
								+ Add output
							</button>
							<button className="primary">Save configuration</button>
							<button
								type="button"
								onClick={() =>
									void run(
										() => api("/devices/" + id + "/refresh", "POST"),
										"Refresh requested",
									)
								}
							>
								Refresh configuration
							</button>
						</div>
					</form>
					<details>
						<summary>Diagnostics</summary>
						<pre>
							{JSON.stringify(
								snapshot.statuses.find((s) => s.deviceId === id) ?? {
									message: "Awaiting heartbeat",
								},
								null,
								2,
							)}
						</pre>
					</details>
					{device?.revoked ? (
						<button
							className="danger"
							onClick={() =>
								void run(async () => {
									await api("/devices/" + id, "DELETE")
									setDraft(null)
								}, "Device deleted. Issue a recovery enrollment in Access.")
							}
						>
							Delete revoked device
						</button>
					) : (
						<button
							className="danger"
							onClick={() => {
								if (
									window.confirm(
										"Revoke REST and MQTT credentials for " +
											id +
											"? This controller will need recovery enrollment.",
									)
								)
									void run(
										() => api("/devices/" + id + "/revoke", "POST"),
										"Credentials revoked",
									)
							}}
						>
							Revoke controller credentials
						</button>
					)}
				</Panel>
			)}
		</>
	)
}

const blankElement: Element = { id: "", name: "", pixelCount: 1, segments: [] }

function CircularLayoutEditor({
	draft,
	devices,
	onGenerate,
}: {
	draft: Element
	devices: Device[]
	onGenerate: (layout: ReturnType<typeof generateCircularLayout>) => void
}) {
	const first = draft.segments[0]
	const [deviceId, setDeviceId] = useState(first?.deviceId ?? devices[0]?.deviceId ?? "")
	const [input, setInput] = useState<CircularLayoutInput>({
		outputIndex: first?.outputIndex ?? 0,
		startPixel: first?.startPixel ?? 0,
		columns: draft.geometry?.columns ?? 20,
		pixelsPerString: draft.geometry ? (first?.physicalPixelCount ?? draft.geometry.levels) : 50,
		skippedAtBase: draft.geometry ? (first?.skippedPixels.length ?? 0) : 3,
		alternate: draft.geometry ? !!first?.reverse !== !!draft.segments[1]?.reverse : true,
		firstReversed: first?.reverse ?? false,
	})
	const device = devices.find((d) => d.deviceId === deviceId)
	let layout: ReturnType<typeof generateCircularLayout> | undefined
	let error = "Choose a controller with an available output."

	if (device) {
		try {
			layout = generateCircularLayout(device.config, input)
		} catch (e) {
			error = (e as Error).message
		}
	}

	return (
		<details className="layout-editor">
			<summary>Generate circular string layout</summary>
			<div className="form-grid">
				<Field label="Layout controller">
					<select
						value={deviceId}
						onChange={(e) => {
							setDeviceId(e.target.value)
							setInput({ ...input, outputIndex: 0, startPixel: 0 })
						}}
					>
						<option value="">Select controller</option>
						{devices.map((d) => (
							<option key={d.deviceId} value={d.deviceId}>
								{d.name} · {d.deviceId}
							</option>
						))}
					</select>
				</Field>
				<Field label="Layout output">
					<select
						value={input.outputIndex}
						onChange={(e) =>
							setInput({ ...input, outputIndex: Number(e.target.value) })
						}
					>
						{device?.config.outputs.map((out, i) => (
							<option key={out.id} value={i}>
								Output {i} · GPIO {out.gpio} · {out.pixelCount} pixels
							</option>
						))}
					</select>
				</Field>
				{(
					[
						["startPixel", "First physical pixel"],
						["columns", "Number of strings"],
						["pixelsPerString", "Physical pixels per string"],
						["skippedAtBase", "Skipped pixels at base"],
					] as const
				).map(([key, label]) => (
					<Field key={key} label={label}>
						<input
							type="number"
							value={input[key]}
							onChange={(e) => setInput({ ...input, [key]: Number(e.target.value) })}
						/>
					</Field>
				))}
				<Field label="First string direction">
					<select
						value={input.firstReversed ? "down" : "up"}
						onChange={(e) =>
							setInput({ ...input, firstReversed: e.target.value === "down" })
						}
					>
						<option value="up">Bottom to top</option>
						<option value="down">Top to bottom</option>
					</select>
				</Field>
				<div className="checks">
					<label>
						<input
							type="checkbox"
							checked={input.alternate}
							onChange={(e) => setInput({ ...input, alternate: e.target.checked })}
						/>
						Alternate string direction
					</label>
				</div>
			</div>
			{layout ? (
				<>
					<p className="small">
						{layout.geometry.columns} strings × {layout.geometry.levels} usable levels ·{" "}
						{layout.pixelCount} logical / {input.columns * input.pixelsPerString}{" "}
						physical pixels
					</p>
					<div
						className="layout-preview"
						aria-label="Unwrapped circular string layout, clockwise from left to right"
					>
						<div className="layout-preview-columns">
							{layout.segments.map((s, column) => (
								<div className="layout-preview-string" key={column}>
									<span>{column}</span>
									<span
										aria-label={s.reverse ? "Top to bottom" : "Bottom to top"}
									>
										{s.reverse ? "↓" : "↑"}
									</span>
									{Array.from({ length: s.physicalPixelCount }, (_, row) => {
										const relative = s.reverse
											? row
											: s.physicalPixelCount - 1 - row
										const skipped = s.skippedPixels.includes(relative)

										return (
											<span
												key={row}
												className={
													skipped
														? "layout-pixel skipped"
														: "layout-pixel"
												}
												title={`Physical pixel ${s.startPixel + relative}${skipped ? " (skipped)" : ""}`}
											/>
										)
									})}
								</div>
							))}
						</div>
					</div>
					<p className="muted small">
						Top to base, columns clockwise. Dark pixels are skipped. The last column
						wraps back to column 0.
					</p>
					<button type="button" onClick={() => onGenerate(layout!)}>
						Generate segments
					</button>
				</>
			) : (
				<p className="muted small" role="status">
					{error}
				</p>
			)}
		</details>
	)
}

function Elements({ snapshot, run }: Work) {
	const [draft, setDraft] = useState<Element>(blankElement)
	const [editing, setEditing] = useState(false)
	const segment = (i: number, patch: Partial<Element["segments"][number]>) =>
		setDraft({
			...draft,
			segments: draft.segments.map((s, n) => (n === i ? { ...s, ...patch } : s)),
		})

	return (
		<div className="split">
			<Panel
				title="Lighting elements"
				action={
					<button
						onClick={() => {
							setDraft(structuredClone(blankElement))
							setEditing(false)
						}}
					>
						+ New
					</button>
				}
			>
				{snapshot.elements.length ? (
					snapshot.elements.map((e) => (
						<button
							className="resource-item"
							key={e.id}
							onClick={() => {
								setDraft(structuredClone(e))
								setEditing(true)
							}}
						>
							<strong>{e.name}</strong>
							<small>
								{e.pixelCount} logical /{" "}
								{e.segments.reduce((n, s) => n + s.physicalPixelCount, 0)} physical
								pixels · {new Set(e.segments.map((s) => s.deviceId)).size} devices
							</small>
						</button>
					))
				) : (
					<p className="muted">Map physical strings to a logical canvas.</p>
				)}
			</Panel>
			<Panel title={editing ? "Edit element" : "Create element"}>
				<form
					onSubmit={(e) => {
						e.preventDefault()

						void run(
							() =>
								api(
									"/elements" + (editing ? "/" + draft.id : ""),
									editing ? "PATCH" : "POST",
									draft,
								),
							"Element mapping saved",
						)
					}}
				>
					<div className="form-grid">
						<Field label="Element ID">
							<input
								value={draft.id}
								disabled={editing}
								required
								pattern="[a-zA-Z0-9_-]+"
								onChange={(e) => setDraft({ ...draft, id: e.target.value })}
							/>
						</Field>
						<Field label="Name">
							<input
								value={draft.name}
								required
								onChange={(e) => setDraft({ ...draft, name: e.target.value })}
							/>
						</Field>
						<Field label="Logical pixels">
							<input
								type="number"
								min="1"
								value={draft.pixelCount}
								onChange={(e) =>
									setDraft({ ...draft, pixelCount: Number(e.target.value) })
								}
							/>
						</Field>
						<Field label="Geometry">
							<select
								value={draft.geometry?.type ?? "linear"}
								onChange={(e) =>
									setDraft({
										...draft,
										geometry:
											e.target.value === "circular"
												? {
														type: "circular",
														columns: 2,
														levels: Math.max(
															1,
															Math.floor(draft.pixelCount / 2),
														),
													}
												: undefined,
									})
								}
							>
								<option value="linear">Linear</option>
								<option value="circular">Circular columns</option>
							</select>
						</Field>
						{draft.geometry &&
							(["columns", "levels"] as const).map((key) => (
								<Field
									key={key}
									label={
										key === "columns" ? "Geometry columns" : "Geometry levels"
									}
								>
									<input
										type="number"
										min={key === "columns" ? 2 : 1}
										value={draft.geometry![key]}
										onChange={(e) =>
											setDraft({
												...draft,
												geometry: {
													...draft.geometry!,
													[key]: Number(e.target.value),
												},
											})
										}
									/>
								</Field>
							))}
					</div>
					<CircularLayoutEditor
						key={editing ? draft.id : "new"}
						draft={draft}
						devices={snapshot.devices}
						onGenerate={(layout) => setDraft({ ...draft, ...layout })}
					/>
					{draft.segments.map((s, i) => (
						<fieldset key={i}>
							<legend>Segment {i + 1}</legend>
							<div className="form-grid">
								<Field label="Controller">
									<select
										value={s.deviceId}
										onChange={(e) => segment(i, { deviceId: e.target.value })}
									>
										{snapshot.devices.map((d) => (
											<option key={d.deviceId} value={d.deviceId}>
												{d.name} · {d.deviceId}
											</option>
										))}
									</select>
								</Field>
								{(
									[
										"outputIndex",
										"startPixel",
										"physicalPixelCount",
										"elementStartPixel",
									] as const
								).map((key) => (
									<Field key={key} label={key}>
										<input
											type="number"
											min="0"
											value={s[key]}
											onChange={(e) =>
												segment(i, { [key]: Number(e.target.value) })
											}
										/>
									</Field>
								))}
								<Field label="Skipped indexes within segment (comma separated)">
									<input
										key={`${draft.id}:${s.skippedPixels.join(",")}`}
										defaultValue={s.skippedPixels.join(",")}
										onBlur={(e) =>
											segment(i, {
												skippedPixels: e.target.value
													.split(",")
													.filter((v) => v.trim())
													.map(Number),
											})
										}
									/>
								</Field>
								<div className="checks">
									<label>
										<input
											type="checkbox"
											checked={s.reverse ?? false}
											onChange={(e) =>
												segment(i, { reverse: e.target.checked })
											}
										/>
										Reverse direction
									</label>
								</div>
							</div>
							<button
								type="button"
								onClick={() =>
									setDraft({
										...draft,
										segments: draft.segments.filter((_, n) => n !== i),
									})
								}
							>
								Remove segment
							</button>
						</fieldset>
					))}
					<p className="muted small">
						Indexes start at zero. Every logical pixel must map once. Skipped physical
						pixels always stay black.
					</p>
					<div className="actions">
						<button
							type="button"
							disabled={!snapshot.devices.length}
							onClick={() =>
								setDraft({
									...draft,
									segments: [
										...draft.segments,
										{
											deviceId: snapshot.devices[0]!.deviceId,
											outputIndex: 0,
											startPixel: 0,
											physicalPixelCount: 1,
											elementStartPixel: 0,
											skippedPixels: [],
										},
									],
								})
							}
						>
							+ Add segment
						</button>
						<button className="primary">Validate & save</button>
						{editing && (
							<button
								className="danger"
								type="button"
								onClick={() =>
									void run(async () => {
										await api("/elements/" + draft.id, "DELETE")
										setDraft(structuredClone(blankElement))
										setEditing(false)
									})
								}
							>
								Delete
							</button>
						)}
					</div>
				</form>
			</Panel>
		</div>
	)
}

function EffectColors({
	comet,
	params,
	update,
}: {
	comet: boolean
	params: Effect["params"]
	update: (params: Effect["params"]) => void
}) {
	const colors = params.colors ?? [params.color ?? "#ffffff"]
	const individualBands = params.colorMode === "bands"
	const setColors = (colors: string[]) => update({ colors, color: colors[0] })

	return (
		<fieldset>
			<legend>{comet ? "Comet trails" : "Spiral colors"}</legend>
			{comet ? (
				<div className="form-grid">
					<Field label="Comets at a time (per tree)">
						<input
							type="number"
							min="1"
							max="256"
							placeholder="Auto"
							value={params.cometCount ?? ""}
							onChange={(e) =>
								update({
									cometCount:
										e.target.value === "" ? undefined : Number(e.target.value),
								})
							}
						/>
						<small>
							Leave blank for an average of one comet per four strings, rounded up.
						</small>
					</Field>
					<Field label="Trail color mode">
						<select
							value={params.trailMode ?? "cycle"}
							onChange={(e) =>
								update({
									trailMode: e.target.value as Effect["params"]["trailMode"],
								})
							}
						>
							<option value="cycle10">Next color every 10 seconds</option>
							<option value="cycle">Next color every 15 seconds</option>
							<option value="random">Random color per comet</option>
						</select>
					</Field>
					<Field label="White head length (pixels)">
						<input
							type="number"
							required
							min="1"
							max="15"
							value={params.headLength ?? 7}
							onChange={(e) => update({ headLength: Number(e.target.value) })}
						/>
					</Field>
					<Field label="Trail length (pixels)">
						<input
							type="number"
							min="10"
							max="20"
							value={params.trailLength ?? 15}
							onChange={(e) => update({ trailLength: Number(e.target.value) })}
						/>
					</Field>
				</div>
			) : (
				<>
					<Field label="Color mode">
						<select
							value={params.colorMode ?? "transition"}
							onChange={(e) =>
								update({
									colorMode: e.target.value as Effect["params"]["colorMode"],
								})
							}
						>
							<option value="transition">Transition between colors</option>
							<option value="bands">Individual bands</option>
						</select>
					</Field>
					<p className="muted small">
						{individualBands
							? "Each color forms its own rotating band, with a one-pixel blend between colors. Increase band width to fill the gaps."
							: "Colors rotate in order, fading from the top to the base."}
					</p>
				</>
			)}
			<div className="form-grid">
				{colors.map((color, index) => (
					<div key={index}>
						<Field label={`Color ${index + 1}`}>
							<input
								type="color"
								value={color}
								onChange={(e) =>
									setColors(
										colors.map((c, i) => (i === index ? e.target.value : c)),
									)
								}
							/>
						</Field>
						{colors.length > 1 && (
							<button
								type="button"
								aria-label={`Remove color ${index + 1}`}
								onClick={() => setColors(colors.filter((_, i) => i !== index))}
							>
								Remove
							</button>
						)}
					</div>
				))}
			</div>
			<div className="form-grid">
				<button
					type="button"
					disabled={colors.length >= 16}
					onClick={() => setColors([...colors, colors[colors.length - 1]!])}
				>
					+ Add color
				</button>
			</div>
			{!comet && !individualBands && (
				<div className="form-grid">
					<Field label="Change color every (seconds)">
						<input
							type="number"
							required
							min="0.05"
							max="3600"
							step="0.001"
							value={
								(params.colorIntervalMs ?? spiralDefaults.colorIntervalMs) / 1000
							}
							onChange={(e) =>
								update({
									colorIntervalMs: Math.round(Number(e.target.value) * 1000),
								})
							}
						/>
					</Field>
					<Field label="Top-to-bottom transition (seconds)">
						<input
							type="number"
							required
							min="0.05"
							max={(params.colorIntervalMs ?? spiralDefaults.colorIntervalMs) / 1000}
							step="0.001"
							value={
								(params.colorTransitionMs ?? spiralDefaults.colorTransitionMs) /
								1000
							}
							onChange={(e) =>
								update({
									colorTransitionMs: Math.round(Number(e.target.value) * 1000),
								})
							}
						/>
					</Field>
				</div>
			)}
		</fieldset>
	)
}

function Scenes({ snapshot, run }: Work) {
	const [draft, setDraft] = useState<Scene>({ id: "", name: "", effects: [] })
	const [editing, setEditing] = useState(false)
	const update = (i: number, patch: Partial<Effect>) =>
		setDraft({
			...draft,
			effects: draft.effects.map((e, n) => (n === i ? { ...e, ...patch } : e)),
		})

	return (
		<div className="split">
			<Panel
				title="Scene library"
				action={
					<button
						onClick={() => {
							setDraft({ id: "", name: "", effects: [] })
							setEditing(false)
						}}
					>
						+ New
					</button>
				}
			>
				{snapshot.scenes.map((s) => (
					<div className="scene-card" key={s.id}>
						<button
							className="resource-item"
							onClick={() => {
								setDraft(structuredClone(s))
								setEditing(true)
							}}
						>
							<strong>{s.name}</strong>
							<small>
								{s.effects.length} effects{" "}
								{snapshot.show?.sceneId === s.id ? "· ACTIVE" : ""}
							</small>
						</button>
						<button
							className="primary"
							onClick={() =>
								void run(
									() => api("/scenes/" + s.id + "/activate", "POST"),
									"Scene activated",
								)
							}
						>
							▶ Activate
						</button>
					</div>
				))}
				<button onClick={() => void run(() => api("/show/stop", "POST"), "Show stopped")}>
					■ Stop & clear overrides
				</button>
			</Panel>
			<Panel title={editing ? "Edit scene" : "Create scene"}>
				<form
					onSubmit={(e) => {
						e.preventDefault()

						void run(
							() =>
								api(
									"/scenes" + (editing ? "/" + draft.id : ""),
									editing ? "PATCH" : "POST",
									draft,
								),
							"Scene saved",
						)
					}}
				>
					<div className="form-grid">
						<Field label="Scene ID">
							<input
								required
								disabled={editing}
								value={draft.id}
								onChange={(e) => setDraft({ ...draft, id: e.target.value })}
							/>
						</Field>
						<Field label="Name">
							<input
								required
								value={draft.name}
								onChange={(e) => setDraft({ ...draft, name: e.target.value })}
							/>
						</Field>
					</div>
					{draft.effects.map((effect, i) => (
						<fieldset key={i}>
							<legend>Effect {i + 1}</legend>
							<div className="form-grid">
								<Field label="Effect">
									<select
										value={effect.type}
										onChange={(e) =>
											update(i, {
												type: e.target.value as Effect["type"],
												params: {
													...effect.params,
													direction: undefined,
													durationMs:
														e.target.value === "aurora"
															? auroraDurationMs
															: effect.params.durationMs,
												},
											})
										}
									>
										{[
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
										].map((type) => (
											<option key={type} value={type}>
												{type === "cometRain" ? "Comet Rain" : type}
											</option>
										))}
									</select>
								</Field>
								{["chase", "rainbow", "gradient", "spiral"].includes(
									effect.type,
								) && (
									<Field label="Direction">
										<select
											value={
												effect.params.direction ??
												(effect.type === "gradient"
													? "up"
													: effect.type === "spiral"
														? "clockwise"
														: "")
											}
											onChange={(e) =>
												update(i, {
													params: {
														...effect.params,
														direction: (e.target.value ||
															undefined) as Effect["params"]["direction"],
													},
												})
											}
										>
											{(effect.type === "chase" ||
												effect.type === "rainbow") && (
												<option value="">Logical pixel order</option>
											)}
											{effect.type !== "gradient" && (
												<>
													<option value="clockwise">Clockwise</option>
													<option value="counterclockwise">
														Counterclockwise
													</option>
												</>
											)}
											{effect.type !== "spiral" && (
												<>
													<option value="up">Up</option>
													<option value="down">Down</option>
												</>
											)}
										</select>
									</Field>
								)}
								{effect.type === "rainbow" && (
									<div className="checks">
										<label>
											<input
												type="checkbox"
												checked={effect.params.smoothRed ?? false}
												onChange={(e) =>
													update(i, {
														params: {
															...effect.params,
															smoothRed: e.target.checked,
														},
													})
												}
											/>
											Smooth red transition
										</label>
									</div>
								)}
								{["chase", "spiral", "snowfall"].includes(effect.type) && (
									<Field
										label={
											effect.type === "snowfall"
												? "Snow trail length (levels)"
												: "Band width"
										}
									>
										<input
											type="number"
											min="1"
											max="32768"
											value={
												effect.params.width ??
												(effect.type === "snowfall" ? 1 : 5)
											}
											onChange={(e) =>
												update(i, {
													params: {
														...effect.params,
														width: Number(e.target.value),
													},
												})
											}
										/>
									</Field>
								)}
								{effect.type === "spiral" && (
									<>
										<Field label="Spiral turns">
											<input
												type="number"
												min="1"
												max="16"
												value={effect.params.turns ?? 1}
												onChange={(e) =>
													update(i, {
														params: {
															...effect.params,
															turns: Number(e.target.value),
														},
													})
												}
											/>
										</Field>
										{effect.params.colorMode !== "bands" && (
											<Field label="Ribbon edge fade (%)">
												<input
													type="number"
													min="0"
													max="50"
													step="1"
													value={Math.round(
														(effect.params.edgeFade ??
															spiralDefaults.edgeFade) * 100,
													)}
													onChange={(e) =>
														update(i, {
															params: {
																...effect.params,
																edgeFade:
																	Number(e.target.value) / 100,
															},
														})
													}
												/>
											</Field>
										)}
									</>
								)}
								{effect.type === "snowfall" && (
									<Field label="Snowfall seed">
										<input
											type="number"
											min="0"
											max="2147483647"
											value={effect.params.seed ?? 1}
											onChange={(e) =>
												update(i, {
													params: {
														...effect.params,
														seed: Number(e.target.value),
													},
												})
											}
										/>
									</Field>
								)}
								{!["spiral", "cometRain", "aurora"].includes(effect.type) && (
									<>
										<Field label="Color">
											<input
												type="color"
												value={effect.params.color ?? "#ff6600"}
												onChange={(e) =>
													update(i, {
														params: {
															...effect.params,
															color: e.target.value,
														},
													})
												}
											/>
										</Field>
										<Field label="Second color (fade / gradient)">
											<input
												type="color"
												value={effect.params.color2 ?? "#000000"}
												onChange={(e) =>
													update(i, {
														params: {
															...effect.params,
															color2: e.target.value,
														},
													})
												}
											/>
										</Field>
									</>
								)}
								<Field
									label={
										effect.type === "spiral"
											? "Rotation duration (milliseconds)"
											: effect.type === "cometRain"
												? "Average flight time (milliseconds)"
												: "Duration (milliseconds)"
									}
								>
									<input
										type="number"
										min="50"
										value={
											effect.params.durationMs ??
											(effect.type === "aurora" ? auroraDurationMs : 2000)
										}
										onChange={(e) =>
											update(i, {
												params: {
													...effect.params,
													durationMs: Number(e.target.value),
												},
											})
										}
									/>
								</Field>
								{effect.type !== "cometRain" && (
									<Field label="Minimum brightness">
										<input
											type="number"
											min="0"
											max="1"
											step="0.05"
											value={effect.params.minBrightness ?? 0.1}
											onChange={(e) =>
												update(i, {
													params: {
														...effect.params,
														minBrightness: Number(e.target.value),
													},
												})
											}
										/>
									</Field>
								)}
								<Field label="Maximum brightness">
									<input
										type="number"
										min="0"
										max="1"
										step="0.05"
										value={effect.params.maxBrightness ?? 1}
										onChange={(e) =>
											update(i, {
												params: {
													...effect.params,
													maxBrightness: Number(e.target.value),
												},
											})
										}
									/>
								</Field>
								<Field label="Sparkle (%)">
									<input
										type="number"
										min="0"
										max="50"
										step="any"
										value={effect.params.sparklePercent ?? 0}
										onChange={(e) =>
											update(i, {
												params: {
													...effect.params,
													sparklePercent: Number(e.target.value),
												},
											})
										}
									/>
									<small className="muted">
										0 disables. Random white flashes last one frame.
									</small>
								</Field>
							</div>
							{(effect.type === "spiral" || effect.type === "cometRain") && (
								<EffectColors
									comet={effect.type === "cometRain"}
									params={effect.params}
									update={(params) =>
										update(i, { params: { ...effect.params, ...params } })
									}
								/>
							)}
							<p className="small">Target elements</p>
							{requiresCircularGeometry(effect) && (
								<p className="muted small">
									This effect requires circular geometry.
								</p>
							)}
							<div className="checks">
								{snapshot.elements.map((el) => (
									<label key={el.id}>
										<input
											type="checkbox"
											checked={effect.targets.includes(el.id)}
											disabled={
												requiresCircularGeometry(effect) &&
												!el.geometry &&
												!effect.targets.includes(el.id)
											}
											onChange={(e) =>
												update(i, {
													targets: e.target.checked
														? [...effect.targets, el.id]
														: effect.targets.filter(
																(id) => id !== el.id,
															),
												})
											}
										/>
										{el.name}
									</label>
								))}
							</div>
							<button
								type="button"
								onClick={() =>
									setDraft({
										...draft,
										effects: draft.effects.filter((_, n) => n !== i),
									})
								}
							>
								Remove effect
							</button>
						</fieldset>
					))}
					<div className="actions">
						<button
							type="button"
							onClick={() =>
								setDraft({
									...draft,
									effects: [
										...draft.effects,
										{
											type: "solid",
											targets: [],
											params: { color: "#ff6600", durationMs: 2000 },
										},
									],
								})
							}
						>
							+ Add effect
						</button>
						<button className="primary">Save scene</button>
					</div>
				</form>
			</Panel>
		</div>
	)
}

function Debugger({ snapshot, run }: Work) {
	const [target, setTarget] = useState("")
	const [color, setColor] = useState("#ff6600")
	const [brightness, setBrightness] = useState(0.3)
	const [pixel, setPixel] = useState("")
	const options = [
		...snapshot.elements.map((e) => ({ value: "element:" + e.id, label: e.name })),
		...snapshot.devices.flatMap((d) =>
			d.config.outputs.map((o, i) => ({
				value: "output:" + d.deviceId + ":" + i,
				label: d.name + " · output " + i + " · GPIO " + o.gpio,
			})),
		),
	]

	return (
		<Panel title="Inspect the physical canvas">
			<p className="muted">
				Overrides are composed by the Show Engine. Skipped pixels stay dark. Identifying an
				output lights the entire output at the selected brightness.
			</p>
			<form
				onSubmit={(e) => {
					e.preventDefault()

					const [kind, id, index] = target.split(":")
					const override: Override = {
						...(kind === "element"
							? { elementId: id }
							: { deviceId: id, outputIndex: Number(index) }),
						color,
						brightness,
						...(pixel === "" ? {} : { pixel: Number(pixel) }),
					}

					void run(() => api("/show/overrides", "PUT", [override]), "Override applied")
				}}
			>
				<div className="form-grid">
					<Field label="Element or physical output">
						<select required value={target} onChange={(e) => setTarget(e.target.value)}>
							<option value="">Choose a target</option>
							{options.map((o) => (
								<option key={o.value} value={o.value}>
									{o.label}
								</option>
							))}
						</select>
					</Field>
					<Field label="Solid color">
						<input
							type="color"
							value={color}
							onChange={(e) => setColor(e.target.value)}
						/>
					</Field>
					<Field label={"Brightness · " + Math.round(brightness * 100) + "%"}>
						<input
							type="range"
							min="0"
							max="1"
							step="0.01"
							value={brightness}
							onChange={(e) => setBrightness(Number(e.target.value))}
						/>
					</Field>
					<Field label="Individual pixel (empty = all)">
						<input
							type="number"
							min="0"
							value={pixel}
							onChange={(e) => setPixel(e.target.value)}
						/>
					</Field>
				</div>
				<div className="actions">
					<button className="primary">Apply / identify output</button>
					<button
						type="button"
						onClick={() =>
							void run(
								() => api("/show/overrides", "PUT", []),
								"Normal scene control restored",
							)
						}
					>
						Restore scene control
					</button>
				</div>
			</form>
			<details>
				<summary>Active overrides ({snapshot.show?.overrides.length ?? 0})</summary>
				<pre>{JSON.stringify(snapshot.show?.overrides ?? [], null, 2)}</pre>
			</details>
		</Panel>
	)
}

function Access({ run }: { run: Work["run"] }) {
	const [hardwareId, setHardwareId] = useState("sim-yard-1")
	const [enrollment, setEnrollment] = useState("")
	const [name, setName] = useState("")
	const [adminToken, setAdminToken] = useState("")
	const [tokens, setTokens] = useState<{ id: string; name: string; expiresAt: string }[]>([])
	const refresh = () => api<typeof tokens>("/auth/tokens").then(setTokens)

	useEffect(() => {
		void refresh()
	}, [])

	return (
		<div className="split">
			<Panel title="Enroll a controller">
				<p className="muted">
					Create a single-use credential bound to an exact hardware identity. ESP
					identities use the lowercase MAC format esp32-aabbccddeeff. Simulators use
					SIM_HARDWARE_ID.
				</p>
				<form
					onSubmit={(e) => {
						e.preventDefault()

						void run(async () => {
							const result = await api<{ token: string }>("/enrollments", "POST", {
								hardwareId,
								minutes: 60,
							})

							setEnrollment(result.token)
						}, "Enrollment credential created. Expires in one hour.")
					}}
				>
					<Field label="Hardware identity">
						<input
							required
							value={hardwareId}
							onChange={(e) => setHardwareId(e.target.value)}
						/>
					</Field>
					<button className="primary">Generate enrollment credential</button>
				</form>
				{enrollment && (
					<div className="secret">
						<p>
							Shown once. Save privately as SIM_PROVISIONING_TOKEN or provision
							firmware secrets.
						</p>
						<code>{enrollment}</code>
					</div>
				)}
				<p className="small muted">
					Recovery: revoke credentials, remove element mappings, delete the revoked
					device, then create a new enrollment for the same hardware identity.
				</p>
			</Panel>
			<Panel title="Administrative Bearer tokens">
				<form
					onSubmit={(e) => {
						e.preventDefault()

						void run(async () => {
							const result = await api<{ token: string }>("/auth/tokens", "POST", {
								name,
								days: 30,
							})

							setAdminToken(result.token)
							await refresh()
						}, "Token created. Expires in 30 days.")
					}}
				>
					<Field label="Token name">
						<input
							required
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="Swagger or local script"
						/>
					</Field>
					<button className="primary">Generate token</button>
				</form>
				{adminToken && (
					<div className="secret">
						<p>Shown once. Store securely.</p>
						<code>{adminToken}</code>
					</div>
				)}
				{tokens.map((t) => (
					<div className="token-row" key={t.id}>
						<div>
							{t.name}
							<small>Expires {new Date(t.expiresAt).toLocaleDateString()}</small>
						</div>
						<button
							onClick={() =>
								void run(async () => {
									await api("/auth/tokens/" + t.id, "DELETE")
									await refresh()
								}, "Token revoked")
							}
						>
							Revoke
						</button>
					</div>
				))}
				<p>
					<a href="/v1/docs/" target="_blank" rel="noreferrer">
						Open API documentation ↗
					</a>
				</p>
			</Panel>
		</div>
	)
}

const isAdmin = location.pathname === "/admin" || location.pathname.startsWith("/admin/")

createRoot(document.getElementById("root")!).render(isAdmin ? <App /> : <GuestHome />)
