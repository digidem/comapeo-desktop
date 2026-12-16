import { execSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { arch, platform } from 'node:os'
import path from 'node:path'
import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import { MakerDeb } from '@electron-forge/maker-deb'
import { MakerDMG } from '@electron-forge/maker-dmg'
import { MakerRpm } from '@electron-forge/maker-rpm'
import { MakerSquirrel } from '@electron-forge/maker-squirrel'
import { MakerZIP } from '@electron-forge/maker-zip'
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives'
import { PluginBase } from '@electron-forge/plugin-base'
import { FusesPlugin } from '@electron-forge/plugin-fuses'
import type {
	ForgeArch,
	ForgeConfig,
	ForgeConfigPlugin,
	ForgeHookFn,
} from '@electron-forge/shared-types'
import { FuseV1Options, FuseVersion } from '@electron/fuses'
import { MakerAppImage } from '@reforged/maker-appimage'
import * as v from 'valibot'
import { parse as parseVersion } from 'verkit'
import { build, createServer, type ViteDevServer } from 'vite'

import packageJSON from './package.json' with { type: 'json' }
import type { AppConfig, AppType } from './src/shared/app.ts'

try {
	loadEnvFile()
} catch (err) {
	console.warn(`Failed to load .env file: ${err}`)
}

const {
	APP_TYPE,
	ASAR,
	COMAPEO_DIAGNOSTICS_METRICS_URL,
	COMAPEO_METRICS_ACCESS_TOKEN,
	COMAPEO_TEST,
	ONLINE_STYLE_URL,
	SENTRY_DSN,
	USER_DATA_PATH,
} = v.parse(
	v.object({
		APP_TYPE: v.optional(
			v.picklist(
				['development', 'internal', 'release-candidate', 'production'],
				"APP_TYPE env variable must be 'development', 'internal', 'release-candidate', or 'production'",
			),
			'development',
		),
		ASAR: v.optional(
			v.pipe(
				v.picklist(
					['true', 'false'],
					"ASAR env variable must be 'true' or 'false'",
				),
				v.transform((v) => v === 'true'),
			),
			'true',
		),
		COMAPEO_METRICS_ACCESS_TOKEN: v.optional(v.string()),
		COMAPEO_DIAGNOSTICS_METRICS_URL: v.optional(v.pipe(v.string(), v.url())),
		COMAPEO_TEST: v.optional(
			v.pipe(
				v.picklist(
					['true', 'false'],
					"ASAR env variable must be 'true' or 'false'",
				),
				v.transform((v) => v === 'true'),
			),
		),
		ONLINE_STYLE_URL: v.pipe(v.string(), v.url()),
		SENTRY_DSN: v.optional(v.pipe(v.string(), v.url())),
		USER_DATA_PATH: v.optional(v.string()),
	}),
	process.env,
)

if (typeof COMAPEO_TEST === 'boolean' && APP_TYPE !== 'internal') {
	throw new Error('COMAPEO_TEST can only be used when APP_TYPE is "internal"')
}

if (!SENTRY_DSN) {
	if (APP_TYPE === 'release-candidate' || APP_TYPE === 'production') {
		throw new Error('SENTRY_DSN must be specified for RC and production builds')
	}

	if (APP_TYPE === 'internal') {
		console.warn(
			'SENTRY_DSN not specified for internal build. App will not report to Sentry.',
		)
	}
}

const RENDERER_VITE_CONFIG_PATH = fileURLToPath(
	new URL('./src/renderer/vite.config.ts', import.meta.url),
)

type CoMapeoDesktopForgePluginConfig = {
	appId: string
	appVersion: string
	isTestEnvironment: boolean
	win32AppUserModelId: string
}

class CoMapeoDesktopForgePlugin extends PluginBase<CoMapeoDesktopForgePluginConfig> {
	name = 'comapeo-desktop'

	#viteDevServer: ViteDevServer | null = null

	constructor(config: CoMapeoDesktopForgePluginConfig) {
		super(config)

		process.on('exit', () => {
			this.#cleanUpVite()
		})

		process.on('SIGINT', () => {
			this.#cleanUpVite()
			process.exit()
		})
	}

	override getHooks() {
		return {
			generateAssets: [this.#createAppConfigFile],
			preStart: [this.#initViteDevServer],
			resolveForgeConfig: [this.#updatePackagerConfig],
			postStart: [this.#hookViteDevServer],
			prePackage: [this.#buildRenderer],
			packageAfterCopy: [this.#moveBuiltRendererApp],
		}
	}

	#createAppConfigFile: ForgeHookFn<'generateAssets'> = async (
		_forgeConfig,
		_platform,
		_version,
	) => {
		const outputPath = fileURLToPath(
			new URL('./app.config.json', import.meta.url),
		)

		const onlineStyleUrl = new URL(ONLINE_STYLE_URL)

		if (
			onlineStyleUrl.host === 'api.mapbox.com' &&
			!onlineStyleUrl.searchParams.has('access_token')
		) {
			console.warn(
				'⚠️ Using a Mapbox style requires an access token. Update the `ONLINE_STYLE_URL` env variable to include it (`?access_token=<token>`)',
			)
		}

		const appConfig: AppConfig = {
			appId: this.config.appId,
			appType: APP_TYPE,
			appVersion: this.config.appVersion,
			asar: ASAR,
			isTestEnvironment: this.config.isTestEnvironment,
			metrics: {
				accessToken: COMAPEO_METRICS_ACCESS_TOKEN,
				diagnosticsUrl: COMAPEO_DIAGNOSTICS_METRICS_URL,
			},
			onlineStyleUrl: onlineStyleUrl.toString(),
			sentryDsn: SENTRY_DSN,
			userDataPath: USER_DATA_PATH,
			win32AppUserModelId:
				process.platform === 'win32'
					? this.config.win32AppUserModelId
					: undefined,
		}

		await fs.writeFile(outputPath, JSON.stringify(appConfig))

		console.log(`✅ Created app config file at ${outputPath}`)
	}

	#initViteDevServer: ForgeHookFn<'preStart'> = async (_opts) => {
		if (APP_TYPE !== 'development') {
			throw new Error(
				`Cannot run the Vite dev server and have APP_TYPE environment variable set to something other than 'develop'`,
			)
		}

		if (this.#viteDevServer) return

		const server = await createServer({ configFile: RENDERER_VITE_CONFIG_PATH })

		try {
			await server.listen()
			console.log('Started Vite dev server')
			server.printUrls()
			this.#viteDevServer = server
		} catch {
			console.log('Vite dev server already running.')
		}
	}

	/**
	 * Coordinates Vite with the Electron app process
	 */
	#hookViteDevServer: ForgeHookFn<'postStart'> = async (
		_forgeConfig,
		appProcess,
	) => {
		appProcess.on('exit', () => {
			if (appProcess.restarted) return
			this.#cleanUpVite()
			process.exit()
		})
	}

	/**
	 * Updates `packagerConfig.ignore` to exclude unnecessary files and
	 * directories from the final package output.
	 */
	#updatePackagerConfig: ForgeHookFn<'resolveForgeConfig'> = async (
		forgeConfig,
	) => {
		const existingIgnores = forgeConfig.packagerConfig.ignore

		const ignoresToAppend = [
			// Unnecessary directories
			/^\/(\.github|\.husky|data|docs|logs|messages|patches|patches-linux|\.tanstack|\.vscode|scripts|tests-e2e)/,
			/^\/node_modules\/\.cache/,
			/^\/node_modules\/\.vite/,
			// Unnecessary files
			/^\/\.env/,
			/^\/.*\.config\.(js|ts)$/,
			/^\/\.eslintcache$/,
			/^\/\.gitignore$/,
			/^\/\.nvmrc$/,
			/^\/\.prettierignore$/,
			/^\/\.tool-versions$/,
			/^\/.*\.p8$/,
			/\.test\.+/,
			/^\/\.gitattributes$/,
			/^\/crowdin.yml$/,
			// NOTE: Omit prebuilds generated by node-gyp-build that are incompatible with the host platform + arch.
			// Since we do not cross-compile, the host determines the target we build for.
			// This prevents issues in the make step.
			new RegExp(`/node_modules/.+/prebuilds/(?!${platform()}-${arch()})`),
		]

		if (existingIgnores) {
			if (typeof existingIgnores === 'function') {
				throw new Error(
					'Cannot override `packagerConfig.ignores` since it is a function',
				)
			}

			forgeConfig.packagerConfig.ignore = [
				...(Array.isArray(existingIgnores)
					? existingIgnores
					: [existingIgnores]),
				...ignoresToAppend,
			]
		} else {
			forgeConfig.packagerConfig.ignore = [...ignoresToAppend]
		}

		return forgeConfig
	}

	/**
	 * Builds the renderer app with Vite (similar to `node --run vite:build`).
	 */
	#buildRenderer: ForgeHookFn<'prePackage'> = async () => {
		if (APP_TYPE === 'development') {
			throw new Error(
				"Cannot package app with APP_TYPE environment variable set to 'development'. You probably should use 'internal' instead.",
			)
		}

		await build({ configFile: RENDERER_VITE_CONFIG_PATH, mode: APP_TYPE })
	}

	/**
	 * Moves the built renderer app from Vite's build output directory (usually
	 * `/dist/`) into the appropriate packaged app directory
	 * (`/<buildPath>/src/renderer/`).
	 */
	#moveBuiltRendererApp: ForgeHookFn<'packageAfterCopy'> = async (
		_config,
		buildPath,
	) => {
		const outPath = path.join(buildPath, './src/renderer')

		try {
			await fs.access(outPath)
			await fs.rm(outPath, { recursive: true, force: true })
		} catch {
			// no-op if out path doesn't exist
		}

		await fs.rename(path.join(buildPath, './dist/renderer'), outPath)
	}

	#cleanUpVite = () => {
		if (!this.#viteDevServer) return

		this.#viteDevServer.close()
		this.#viteDevServer = null
	}
}

const properties = getPropertiesForAppType(APP_TYPE)

const plugins: Array<ForgeConfigPlugin> = [
	new CoMapeoDesktopForgePlugin({
		appId: properties.appBundleId,
		appVersion: properties.appVersion,
		win32AppUserModelId: properties.win32AppUserModelId,
		isTestEnvironment: !!COMAPEO_TEST,
	}),
	// Fuses are used to enable/disable various Electron functionality
	// at package time, before code signing the application
	new FusesPlugin({
		version: FuseVersion.V1,
		[FuseV1Options.RunAsNode]: false,
		[FuseV1Options.EnableCookieEncryption]: true,
		[FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
		// NOTE: See known issues in https://playwright.dev/docs/api/class-electron
		[FuseV1Options.EnableNodeCliInspectArguments]: !!COMAPEO_TEST,
		[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
		[FuseV1Options.OnlyLoadAppFromAsar]: ASAR,
	}),
]

if (ASAR) {
	plugins.push(new AutoUnpackNativesPlugin({}))
}

const SIGNING_REQUIRED =
	APP_TYPE === 'release-candidate' || APP_TYPE === 'production'

const osxPackagerConfig =
	platform() === 'darwin' ? getOsxPackagerConfig(SIGNING_REQUIRED) : undefined

const windowsSign =
	platform() === 'win32' ? getWindowsSignConfig(SIGNING_REQUIRED) : undefined

export default {
	packagerConfig: {
		...osxPackagerConfig,
		asar: ASAR,
		// macOS: https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleidentifier
		appBundleId: properties.appBundleId,
		icon: './assets/icon',
		name: properties.appNameExternal,
		executableName: properties.executableName,
		windowsSign,
	},
	rebuildConfig: {
		// NOTE: Fixes an issue where @electron/rebuild attempts to rebuild better-sqlite@13 instead of using the prebuilds on Windows
		// (see https://github.com/WiseLibs/better-sqlite3/issues/1503#issuecomment-5134468366).
		// Empty array disables rebuilding for all native modules. If building for a platform where prebuilds do not exist,
		// will need to update this line with the relevant module(s).
		onlyModules: [],
	},
	makers: [
		new MakerSquirrel((arch) => ({
			iconUrl:
				'https://raw.githubusercontent.com/digidem/comapeo-desktop/232a55085e10f6b59f639aa86be0c46a71ed5110/assets/icon.ico',
			setupIcon: './assets/icon.ico',
			authors: 'Awana Digital',
			// https://www.electronforge.io/config/makers/squirrel.windows#spaces-in-the-app-name
			name: properties.win32ProductName,
			exe: `${properties.executableName}.exe`,
			setupExe: `${properties.executableName}-${packageJSON.version}-win32-${arch}-setup.exe`,
			noMsi: true,
			windowsSign,
		})),
		new MakerDMG({ icon: './assets/icon.icns' }),
		new MakerZIP(undefined, ['darwin']),
		new MakerAppImage(
			{
				options: {
					bin: properties.executableName,
					icon: './assets/icon.png',
					name: properties.appNameInternal,
					productName: properties.appNameExternal,
				},
			},
			['linux'],
		),
		new MakerDeb(
			{
				options: {
					bin: properties.executableName,
					icon: './assets/icon.png',
					name: properties.appNameInternal,
					productName: properties.appNameExternal,
				},
			},
			['linux'],
		),
		new MakerRpm(
			{
				options: {
					bin: properties.executableName,
					icon: './assets/icon.png',
					name: properties.appNameInternal,
					productName: properties.appNameExternal,
				},
			},
			['linux'],
		),
	],
	hooks: {
		readPackageJson: async (_config, packageJson) => {
			// We need to update this in order for Electron to use the desired name (it uses this field if present).
			// This leads to the desired outcome of properly isolated application data when having several apps on the same machine.
			packageJson.productName = properties.appNameExternal

			return packageJson
		},
		// NOTE: Does the following
		// 1. Creates an output directory at `out/distributables` that contains just the distributable assets (see [`create-builds`](./github/workflows/create-builds.yml) workflow).
		// 2. Creates an output directory at `out/manifests` that contains builds manifest files used for remote storage upload (see [relevant script](./scripts/upload-release-to-remote-storage.ts)).
		postMake: async (config, makeResults) => {
			const outDir =
				config.outDir || fileURLToPath(new URL('./out', import.meta.url))
			const distributablesDir = path.join(outDir, 'distributables')
			const manifestsDir = path.join(outDir, 'manifests')

			// 1. Create output directories
			await fs.mkdir(distributablesDir, { recursive: true })
			await fs.mkdir(manifestsDir, { recursive: true })

			const APP_TYPE_TO_BUILD_TYPE: Record<
				typeof APP_TYPE,
				'pre' | 'rc' | 'release'
			> = {
				development: 'pre',
				internal: 'pre',
				'release-candidate': 'rc',
				production: 'release',
			}

			const normalizedMakeResults = makeResults.map((result) => {
				return {
					...result,
					artifacts: result.artifacts.map((artifactPath) => {
						const parsedArtifact = path.parse(artifactPath)

						let name = parsedArtifact.name

						if (name.includes(' ')) {
							console.log(`⚠️ Replacing spaces in "${name}" with underscores`)
							name = name.replaceAll(' ', '_')
						}

						const normalizedFilename = `${name}${parsedArtifact.ext}`

						return {
							originalArtifactPath: artifactPath,
							updatedArtifactPath: path.join(
								distributablesDir,
								normalizedFilename,
							),
							normalizedFilename,
						}
					}),
				}
			})

			// 2. Copy artifacts to relevant output directory.
			await Promise.all(
				normalizedMakeResults
					.flatMap((result) => result.artifacts)
					.map(async ({ originalArtifactPath, updatedArtifactPath }) => {
						await fs.cp(originalArtifactPath, updatedArtifactPath)
						console.log(`✅ Copied make artifact to ${updatedArtifactPath}`)
					}),
			)

			const platformToBuildsMap = new Map<
				`${string}:${string}`,
				Array<{
					arch: ForgeArch
					artifactPath: string
					uploadPath: string
					platform: string
					type: string
				}>
			>()

			for (const result of normalizedMakeResults) {
				let platform: 'macos' | 'windows' | 'linux'

				switch (result.platform) {
					case 'darwin': {
						platform = 'macos'
						break
					}
					case 'linux': {
						platform = 'linux'
						break
					}
					case 'win32': {
						platform = 'windows'
						break
					}
					default: {
						console.log('Ignoring maker result for platform', result.platform)
						continue
					}
				}

				let assetType:
					'AppImage' | 'deb' | 'dmg' | 'exe' | 'rpm' | 'zip' | undefined

				switch (result.maker) {
					case 'AppImage': {
						assetType = 'AppImage'
						break
					}
					case 'deb': {
						assetType = 'deb'
						break
					}
					case 'dmg': {
						assetType = 'dmg'
						break
					}
					case 'rpm': {
						assetType = 'rpm'
						break
					}
					case 'squirrel': {
						assetType = 'exe'
						break
					}
					case 'zip': {
						assetType = 'zip'
						break
					}
					default: {
						console.log('⚠️ Ignoring make result of maker:', result.maker)
					}
				}

				if (!assetType) {
					continue
				}

				const matchingArtifact = result.artifacts.find((a) =>
					a.normalizedFilename.endsWith(`.${assetType}`),
				)

				if (!matchingArtifact) {
					throw new Error(`Did not find matching artifact for ${assetType}`)
				}

				const key = `${platform}:${result.arch}` as const
				const uploadPathBase = `${platform}/${APP_TYPE_TO_BUILD_TYPE[APP_TYPE]}/${packageJSON.version}/`

				platformToBuildsMap.set(key, [
					...(platformToBuildsMap.get(key) || []),
					{
						arch: result.arch,
						artifactPath: matchingArtifact.updatedArtifactPath,
						platform,
						type: assetType,
						uploadPath: `${uploadPathBase}${matchingArtifact.normalizedFilename}`,
					},
				])
			}

			// 3. Write build manifests to relevant output directory.
			await Promise.all(
				Array.from(platformToBuildsMap.entries()).map(async ([key, value]) => {
					const [platform, arch] = key.split(':')

					if (!(platform && arch)) {
						throw new Error(`Unexpected platform + arch: ${{ platform, arch }}`)
					}

					const targetPath = path.join(
						manifestsDir,
						`${platform}_${arch}.manifest.json`,
					)

					await fs.writeFile(targetPath, JSON.stringify(value))

					console.log(`✅ Created builds manifest file at ${targetPath}`)
				}),
			)
		},
	},
	plugins,
} satisfies ForgeConfig

function getOsxPackagerConfig(
	signingRequired: boolean,
):
	| Required<
			Pick<
				NonNullable<ForgeConfig['packagerConfig']>,
				'osxSign' | 'osxNotarize'
			>
	  >
	| undefined {
	const AppleNotarizeEnv = v.object({
		APPLE_API_KEY_ID: v.optional(v.pipe(v.string(), v.minLength(1))),
		APPLE_API_KEY_ISSUER: v.optional(v.pipe(v.string(), v.minLength(1))),
		APPLE_API_KEY_PATH: v.optional(v.pipe(v.string(), v.minLength(1))),
		APPLE_SIGN_IDENTITY: v.optional(v.pipe(v.string(), v.minLength(1))),
	})

	const {
		APPLE_API_KEY_ID,
		APPLE_API_KEY_ISSUER,
		APPLE_API_KEY_PATH,
		APPLE_SIGN_IDENTITY,
	} = v.parse(AppleNotarizeEnv, process.env)

	if (!APPLE_SIGN_IDENTITY) {
		if (signingRequired) {
			throw new Error(
				'App signing and notarization is required but APPLE_SIGN_IDENTITY env variable is not set.',
			)
		}

		console.warn(
			'⚠️ APPLE_SIGN_IDENTITY env variable is not set. App will not be signed and notarized.',
		)

		return undefined
	}

	if (!(APPLE_API_KEY_ID && APPLE_API_KEY_ISSUER && APPLE_API_KEY_PATH)) {
		throw new Error(
			'App notarization required but APPLE_API_KEY_ID, and APPLE_API_KEY_ISSUER, and APPLE_API_KEY_PATH env variables are not set.',
		)
	}

	console.log('✅ App signing and notarization are enabled.')

	return {
		osxSign: {
			identity: APPLE_SIGN_IDENTITY,
			optionsForFile: () => {
				return {
					hardenedRuntime: true,
					// NOTE: These get merged with `@electron/osx-sign`'s defaults (https://github.com/electron/osx-sign/tree/main/entitlements)
					entitlements: [
						// NOTE: Security entitlements related to enabling hardened runtime (https://developer.apple.com/documentation/security/hardened-runtime)
						'com.apple.security.cs.allow-dyld-environment-variables',
						'com.apple.security.cs.allow-jit',
						'com.apple.security.cs.allow-unsigned-executable-memory',
						'com.apple.security.cs.disable-library-validation',
						// NOTE: Other security entitlements (https://developer.apple.com/documentation/bundleresources/security-entitlements)
						'com.apple.security.files.user-selected.read-only',
						'com.apple.security.files.user-selected.read-write',
						'com.apple.security.network.client',
						'com.apple.security.network.server',
					],
				}
			},
		},
		osxNotarize: {
			appleApiIssuer: APPLE_API_KEY_ISSUER,
			appleApiKey: APPLE_API_KEY_PATH,
			appleApiKeyId: APPLE_API_KEY_ID,
		},
	}
}

function getWindowsSignConfig(signingRequired: boolean) {
	const WindowsSignEnv = v.object({
		AZURE_CLIENT_ID: v.optional(v.pipe(v.string(), v.minLength(1))),
		AZURE_CLIENT_SECRET: v.optional(v.pipe(v.string(), v.minLength(1))),
		AZURE_CODE_SIGNING_DLIB: v.optional(v.pipe(v.string(), v.minLength(1))),
		AZURE_METADATA_JSON: v.optional(v.pipe(v.string(), v.minLength(1))),
		AZURE_TENANT_ID: v.optional(v.pipe(v.string(), v.minLength(1))),
		SIGNTOOL_PATH: v.optional(v.pipe(v.string(), v.minLength(1))),
	})

	const {
		AZURE_CLIENT_ID,
		AZURE_CLIENT_SECRET,
		AZURE_CODE_SIGNING_DLIB,
		AZURE_METADATA_JSON,
		AZURE_TENANT_ID,
		SIGNTOOL_PATH,
	} = v.parse(
		signingRequired ? v.required(WindowsSignEnv) : WindowsSignEnv,
		process.env,
	)

	const missingEnvVariables: Array<string> = []

	for (const [name, value] of Object.entries({
		AZURE_CLIENT_ID,
		AZURE_CLIENT_SECRET,
		AZURE_CODE_SIGNING_DLIB,
		AZURE_METADATA_JSON,
		AZURE_TENANT_ID,
		SIGNTOOL_PATH,
	})) {
		if (!value) {
			missingEnvVariables.push(name)
		}
	}

	if (missingEnvVariables.length > 0) {
		console.log(
			`⚠️ App will not be signed due to missing environment variables: ${missingEnvVariables.join(', ')}`,
		)
		return undefined
	}

	return {
		signToolPath: SIGNTOOL_PATH,
		signWithParams: `/v /debug /dlib ${AZURE_CODE_SIGNING_DLIB} /dmdf ${AZURE_METADATA_JSON}`,
		timestampServer: 'http://timestamp.acs.microsoft.com',
		hashes: [
			// NOTE: Bypasses need to use enum type from @electron/windows-sign
			'sha256' as never,
		],
	}
}

function getPropertiesForAppType(appType: AppType): {
	appBundleId: string
	/**
	 * App name used for userfacing configurations e.g. `CoMapeo Desktop`
	 */
	appNameExternal: string
	/**
	 * App name used for generally non-userfacing configurations and
	 * identification e.g. `comapeo-desktop-rc`
	 */
	appNameInternal: string
	appVersion: string
	executableName: string
	win32AppUserModelId: string
	win32ProductName: string
} {
	const baseAppBundleId = 'app.comapeo'
	const baseExecutableName = 'comapeo-desktop'
	const baseAppNameExternal = packageJSON.productName
	const baseAppNameInternal = packageJSON.name

	const isMacOS = process.platform === 'darwin'

	switch (appType) {
		case 'development': {
			const appTypeSuffix = 'dev'
			const appNameExternal = `${baseAppNameExternal} Dev`
			const appNameInternal = `${baseAppNameInternal}-${appTypeSuffix}`

			const {
				productName: win32ProductName,
				appUserModelId: win32AppUserModelId,
			} = getWin32PackagingStrings({ appNameExternal, appNameInternal })

			const appVersion = getAppVersion({
				version: packageJSON.version,
				appType,
				appTypeSuffix,
			})

			return {
				appBundleId: `${baseAppBundleId}.${appTypeSuffix}`,
				appNameExternal,
				appNameInternal,
				appVersion,
				executableName: isMacOS
					? appNameExternal
					: `${baseExecutableName}-${appTypeSuffix}`,
				win32AppUserModelId,
				win32ProductName,
			}
		}
		case 'internal': {
			const appTypeSuffix = 'internal'
			const appNameExternal = `${baseAppNameExternal} Internal`
			const appNameInternal = `${baseAppNameInternal}-${appTypeSuffix}`

			const {
				productName: win32ProductName,
				appUserModelId: win32AppUserModelId,
			} = getWin32PackagingStrings({ appNameExternal, appNameInternal })

			const appVersion = getAppVersion({
				version: packageJSON.version,
				appType,
				appTypeSuffix,
			})

			return {
				appBundleId: `${baseAppBundleId}.${appTypeSuffix}`,
				appNameExternal,
				appNameInternal,
				appVersion,
				executableName: isMacOS
					? appNameExternal
					: `${baseExecutableName}-${appTypeSuffix}`,
				win32AppUserModelId,
				win32ProductName,
			}
		}
		case 'release-candidate': {
			const appTypeSuffix = 'rc'
			const appNameExternal = `${baseAppNameExternal} RC`
			const appNameInternal = `${baseAppNameInternal}-${appTypeSuffix}`

			const {
				productName: win32ProductName,
				appUserModelId: win32AppUserModelId,
			} = getWin32PackagingStrings({ appNameExternal, appNameInternal })

			const appVersion = getAppVersion({
				version: packageJSON.version,
				appType,
				appTypeSuffix,
			})

			return {
				appBundleId: `${baseAppBundleId}.${appTypeSuffix}`,
				appNameExternal,
				appNameInternal,
				appVersion,
				executableName: isMacOS
					? appNameExternal
					: `${baseExecutableName}-${appTypeSuffix}`,
				win32AppUserModelId,
				win32ProductName,
			}
		}
		case 'production': {
			const {
				productName: win32ProductName,
				appUserModelId: win32AppUserModelId,
			} = getWin32PackagingStrings({
				appNameExternal: baseAppNameExternal,
				appNameInternal: baseAppNameInternal,
			})

			const appVersion = getAppVersion({
				version: packageJSON.version,
				appType,
			})

			return {
				appBundleId: baseAppBundleId,
				appNameExternal: baseAppNameExternal,
				appNameInternal: baseAppNameInternal,
				appVersion,
				executableName: isMacOS ? baseAppNameExternal : baseExecutableName,
				win32AppUserModelId,
				win32ProductName,
			}
		}
	}
}

/**
 * Get the user-facing app version. This is different from the versions used by
 * `@electron/packager` internally, which needs to conform to platform-specific
 * requirements around format:
 *
 * - MacOS:
 *   https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleversion
 *   and //
 *   https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleshortversionstring
 * - Windows:
 *   https://learn.microsoft.com/en-us/windows/win32/menurc/versioninfo-resource#parameters
 */
function getAppVersion(options: {
	version: string
	appType: AppType
	appTypeSuffix?: string
}) {
	const commitSHA = (
		process.env.BUILD_SHA || execSync('git rev-parse HEAD').toString().trim()
	).slice(0, 7)

	const { major, minor, patch } = parseVersion(options.version)

	if (options.appType === 'development') {
		return options.appTypeSuffix
			? `${major}.${minor}.${patch}-${options.appTypeSuffix}+${commitSHA}`
			: `${major}.${minor}.${patch}+${commitSHA}`
	} else if (
		options.appType === 'internal' ||
		options.appType === 'release-candidate'
	) {
		return options.appTypeSuffix
			? `${minor}.${patch}-${options.appTypeSuffix}+${commitSHA}`
			: `${minor}.${patch}+${commitSHA}`
	}

	return `${minor}.${patch}`
}

/**
 * Derives the relevant components of the package name used for Win32
 * applications.
 *
 * https://learn.microsoft.com/en-us/windows/win32/shell/appids
 */
function getWin32PackagingStrings({
	appNameExternal,
	appNameInternal,
}: {
	appNameExternal: string
	appNameInternal: string
}): {
	productName: string
	appUserModelId: string
} {
	const productName = appNameExternal.replaceAll(' ', '')

	return {
		productName,
		// Documentation in https://www.electronforge.io/config/makers/squirrel.windows#spaces-in-the-app-name
		// is slightly incorrect: https://github.com/electron/forge/issues/3118
		appUserModelId: `com.squirrel.${productName}.${appNameInternal}`,
	}
}
