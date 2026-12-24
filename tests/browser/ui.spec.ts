import { test, expect } from "@playwright/test"
import { readFile } from "node:fs/promises"

test("administrator can use the realtime dashboard and every management page", async ({ page }) => {
	const errors: string[] = []

	page.on("pageerror", (e) => errors.push(e.message))
	await page.goto("/admin")
	await expect(page.getByRole("heading", { name: "Lightshow", exact: true })).toBeVisible()

	await page
		.getByLabel("Administrator password")
		.fill((await readFile(".local/admin-password", "utf8")).trim())

	await page.getByRole("button", { name: "Sign in", exact: false }).click()
	await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible()
	await expect(page.locator(".sidebar-footer")).toContainText("Live connection")
	await page.screenshot({ path: ".local/dashboard-desktop.png", fullPage: true })

	for (const name of [
		"Devices",
		"Elements",
		"Scenes",
		"Lighting debugger",
		"General",
		"Access",
	]) {
		await page.getByRole("navigation").getByRole("button", { name, exact: false }).click()
		await expect(page.getByRole("heading", { name, exact: true })).toBeVisible()
	}

	await expect(page.getByLabel("Hardware identity")).toHaveValue("sim-yard-1")

	const docs = await page.context().newPage()

	await docs.goto("/v1/docs/")
	await expect(docs.getByRole("heading", { name: /Lightshow API/ })).toBeVisible()
	await docs.close()
	await page.setViewportSize({ width: 390, height: 844 })

	await page
		.getByRole("navigation")
		.getByRole("button", { name: "Dashboard", exact: false })
		.click()

	await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible()
	await page.screenshot({ path: ".local/dashboard-mobile.png", fullPage: true })

	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth > window.innerWidth,
	)

	expect(overflow).toBe(false)
	expect(errors).toEqual([])
})

test("phone and tablet guests can take turns painting the tree", async ({
	page,
	browser,
	baseURL,
}) => {
	test.setTimeout(60000)
	const guestURL = process.env.GUEST_HTTP_ORIGIN || baseURL

	const admin = (path: string, method = "GET", data?: unknown, token?: string) =>
		page.evaluate(
			async ({ path, method, data, token }) => {
				const response = await fetch("/v1" + path, {
					method,
					signal: AbortSignal.timeout(5000),
					headers: {
						...(data === undefined ? {} : { "content-type": "application/json" }),
						...(token ? { authorization: `Bearer ${token}` } : {}),
					},
					body: data === undefined ? undefined : JSON.stringify(data),
				})

				return { status: response.status, data: await response.json() }
			},
			{ path, method, data, token },
		)
	const phone = await browser.newContext({
		baseURL: guestURL,
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
	})
	const tablet = await browser.newContext({
		baseURL: guestURL,
		viewport: { width: 820, height: 1180 },
		isMobile: true,
		hasTouch: true,
	})
	const hardwareId = `browser-${Date.now().toString(36)}`
	const elementId = `${hardwareId}-tree`
	let deviceId: string | undefined
	let savedSettings: unknown

	try {
		await page.goto("/admin")
		await page
			.getByLabel("Administrator password")
			.fill((await readFile(".local/admin-password", "utf8")).trim())
		await page.getByRole("button", { name: /Sign in/ }).click()
		await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible()
		const settings = await admin("/settings")

		expect(settings.status).toBe(200)
		savedSettings = settings.data

		const enrollment = await admin("/enrollments", "POST", { hardwareId, minutes: 5 })

		expect(enrollment.status).toBe(200)
		const device = await admin(
			"/devices/init",
			"POST",
			{ hardwareId, board: "esp32dev" },
			enrollment.data.token,
		)

		expect(device.status).toBe(200)
		deviceId = device.data.deviceId

		expect(
			(
				await admin("/elements", "POST", {
					id: elementId,
					name: "Browser test tree",
					pixelCount: 100,
					geometry: { type: "circular", columns: 10, levels: 10 },
					segments: [
						{
							deviceId,
							outputIndex: 0,
							startPixel: 0,
							physicalPixelCount: 100,
							elementStartPixel: 0,
							skippedPixels: [],
						},
					],
				})
			).status,
		).toBe(200)
		expect(
			(await admin("/settings", "PUT", { guestMode: "off", treeElementId: null })).status,
		).toBe(200)

		const first = await phone.newPage()
		const second = await tablet.newPage()

		for (const guest of [first, second]) {
			await guest.goto("/")
			await expect(guest).toHaveURL(new URL("/", guestURL!).href)
			await guest.getByRole("button", { name: /Draw the tree/ }).tap()
			await expect(guest.getByRole("heading", { name: "Draw the tree" })).toBeVisible()
		}

		await first.getByRole("button", { name: "Begin!" }).tap()
		await expect(first.getByRole("status")).toContainText("turned off")
		await page
			.getByRole("navigation")
			.getByRole("button", { name: /General/ })
			.click()
		await page.getByLabel("Guest interaction mode").selectOption("auto")
		await page.getByLabel("Christmas tree element").selectOption(elementId)
		await page.getByRole("button", { name: "Save settings" }).click()
		await expect(page.getByRole("status")).toContainText("Saved")

		await first.getByRole("button", { name: "Begin!" }).tap()
		await expect(first.getByRole("heading", { name: "It's your turn!" })).toBeVisible()
		await second.getByRole("button", { name: "Begin!" }).tap()
		await expect(second.getByRole("status")).toContainText("You're next!")

		const canvas = first.getByLabel(/Christmas tree drawing canvas/)
		const swatches = {
			Red: "ff0000",
			Yellow: "ffff00",
			Orange: "ff8000",
			Green: "00ff00",
			Purple: "800080",
			Pink: "ff0080",
			White: "ffffff",
			Blue: "0000ff",
		}

		for (const [name, hex] of Object.entries(swatches)) {
			await first.getByRole("button", { name, exact: true }).tap()

			const bounds = (await canvas.boundingBox())!
			const painted = first.waitForResponse(
				(response) => response.url().endsWith("/tree-drawing/drawing") && response.ok(),
				{ timeout: 5000 },
			)

			await first.touchscreen.tap(
				bounds.x + bounds.width / 2,
				bounds.y + bounds.height * 0.75,
			)

			const colors = (await painted).request().postDataJSON().colors as string

			expect(colors.match(/.{6}/g)).toContain(hex)
		}

		await first.screenshot({ path: ".local/guest-phone.png", fullPage: true })
		await first.getByRole("button", { name: "Stop drawing" }).tap()
		await expect(second.getByRole("heading", { name: "It's your turn!" })).toBeVisible()
		await second.screenshot({ path: ".local/guest-tablet.png", fullPage: true })

		for (const guest of [first, second]) {
			const overflow = await guest.evaluate(
				() => document.documentElement.scrollWidth > window.innerWidth,
			)

			expect(overflow).toBe(false)
		}
	} finally {
		await Promise.all([phone.close(), tablet.close()])

		if (savedSettings) await admin("/settings", "PUT", savedSettings)

		if (deviceId) {
			await admin(`/elements/${elementId}`, "DELETE")
			await admin(`/devices/${deviceId}/revoke`, "POST")
			await admin(`/devices/${deviceId}`, "DELETE")
		}
	}
})
