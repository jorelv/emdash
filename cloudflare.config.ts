import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "emdash",
		compatibilityDate: "2026-07-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "./src/worker.ts",
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
		],
		env: {
			DB: bindings.d1({
				name: "my-emdash-site",
				id: "2df87cee-af5e-4b65-add4-15d3ad6821f0",
			}),
			MEDIA: bindings.r2({
				name: "my-emdash-media",
			}),
			SESSION: bindings.kv({
				id: "0bb54ca09c2041c4a0589affc25f0b08",
			}),
			IMAGES: bindings.images(),
			AI_SEARCH: bindings.aiSearchNamespace({
				namespace: "default",
			}),
			EMAIL: bindings.sendEmail(),
			EMDASH_ROOMS: bindings.durableObject({
				worker: "emdash",
				exportName: "EmDashRoom",
			}),
			// Sandboxed plugins require Worker Loader (Workers Paid plan). Uncomment to enable:
			// LOADER: bindings.workerLoader(),
		},
		exports: {
			EmDashRoom: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
