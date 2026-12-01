import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
	globalIgnores([
		"node_modules",
		"dist",
		"main.js",
		"esbuild.config.mjs",
		"version-bump.mjs",
	]),
	...obsidianmd.configs.recommended,
	{
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.*"],
				},
			},
		},
		rules: {
			"obsidianmd/sample-names": "off",
			"obsidianmd/ui/sentence-case": [
				"warn",
				{
					brands: [
						"Obsidian",
						"GitHub",
						"Google",
						"Google Calendar",
						"Google Cloud",
						"Google Meet",
						"Markdown",
						"OAuth",
					],
					acronyms: ["ID", "API", "PKCE", "HTTP", "URL", "NOW", "AM", "PM"],
				},
			],
		},
	},
]);
