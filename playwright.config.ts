import { defineConfig } from "@playwright/test"

const baseURL = process.env.PUBLIC_ORIGIN ?? "https://lightshow.home.arpa"

export default defineConfig({
	testDir: "tests/browser",
	timeout: 30000,
	workers: 1,
	use: {
		channel: "chrome",
		baseURL,
		viewport: { width: 1440, height: 1000 },
		launchOptions: {
			args: [
				`--ignore-certificate-errors-spki-list=${process.env.LIGHTSHOW_TEST_SPKI ?? ""}`,
				`--host-resolver-rules=MAP ${new URL(baseURL).hostname} 127.0.0.1`,
			],
		},
	},
	reporter: "list",
})
