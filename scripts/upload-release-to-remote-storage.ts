import { globSync, openAsBlob, readFileSync } from 'node:fs'
import { extname, isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { S3mini } from 's3mini'
import * as v from 'valibot'

type DownloadsManifest = {
	version: string
	assets: Array<{
		platform: string
		type: string
		builds: Record<string, { file_path: string }>
	}>
}

const { values } = parseArgs({
	strict: true,
	options: {
		buildType: { type: 'string' },
		debug: { type: 'boolean' },
		input: { type: 'string' },
		version: { type: 'string' },
	},
})

v.assert(
	v.object({
		buildType: v.picklist(['pre', 'rc', 'release']),
		debug: v.optional(v.boolean()),
		input: v.string(),
		version: v.string(),
	}),
	values,
)

const inputDir = isAbsolute(values.input)
	? values.input
	: join(process.cwd(), values.input)

const inputFiles = globSync('*.manifest.json', { cwd: inputDir })

const BuildSchema = v.object({
	arch: v.string(),
	artifactPath: v.string(),
	platform: v.string(),
	type: v.string(),
	uploadPath: v.string(),
})
type Build = v.InferOutput<typeof BuildSchema>

const buildsManifestEntries: Array<Build> = []

for (const filename of inputFiles) {
	const parsedManifest = JSON.parse(
		readFileSync(join(inputDir, filename), 'utf-8'),
	)

	v.assert(v.array(BuildSchema), parsedManifest)

	buildsManifestEntries.push(...parsedManifest)
}

const downloadsManifestAssets = getDownloadsManifestAssets(
	buildsManifestEntries,
)

const s3 = new S3mini({
	accessKeyId: process.env.R2_ACCESS_KEY!,
	secretAccessKey: process.env.R2_SECRET_KEY!,
	endpoint: process.env.R2_ENDPOINT!,
	region: 'auto',
})

// 1. Upload builds
const EXT_TO_CONTENT_TYPE: Record<string, string> = {
	'.deb': 'application/x-debian-package',
	'.dmg': 'application/x-apple-diskimage',
	'.exe': 'application/vnd.microsoft.portable-executable',
	'.rpm': 'application/x-rpm',
	'.zip': 'application/zip',
}

const uploadResults = await Promise.allSettled([
	// Upload manifest file
	(async () => {
		const latestJsonUploadPath = `desktop/${values.buildType}/latest.json`

		const manifest = JSON.stringify({
			version: values.version,
			assets: downloadsManifestAssets,
		} satisfies DownloadsManifest)

		const assetLabel = 'manifest'

		if (values.debug) {
			console.group(assetLabel)
			console.log(`Uploading to: ${latestJsonUploadPath}`)
			console.log(`Data: ${manifest}`)
			console.groupEnd()
		}

		try {
			await s3.putObject(latestJsonUploadPath, manifest, 'application/json')
			console.log(`✅ Uploaded asset: ${assetLabel}`)
		} catch (reason) {
			throw new Error(`Failed to upload asset: ${assetLabel}`, {
				cause: reason,
			})
		}
	})(),
	// Upload builds
	...buildsManifestEntries.map(async (entry) => {
		const contentType = EXT_TO_CONTENT_TYPE[extname(entry.artifactPath)]

		const fileBlob = await openAsBlob(entry.artifactPath)

		const assetLabel = `${entry.type} (${entry.platform}, ${entry.arch})`

		if (values.debug) {
			console.group(assetLabel)
			console.log(`Using artifact at: ${entry.artifactPath}`)
			console.log(`Uploading to: ${entry.uploadPath}`)
			console.log(`Content type: ${contentType}`)
			console.log(`Content size: ${fileBlob.size}`)
			console.groupEnd()
		}

		try {
			await s3.putAnyObject(entry.uploadPath, fileBlob, contentType)
			console.log(`✅ Uploaded asset: ${assetLabel}`)
		} catch (reason) {
			throw new Error(`Failed to upload asset: ${assetLabel}`, {
				cause: reason,
			})
		}
	}),
])

const failedUploadResults = uploadResults.filter((r) => r.status === 'rejected')

if (failedUploadResults.length > 0) {
	console.error(failedUploadResults.map((r) => r.reason))
	process.exit(1)
}

function getDownloadsManifestAssets(
	entries: Array<Build>,
): DownloadsManifest['assets'] {
	const platformToBuildsMap = new Map<
		`${string}:${string}`,
		Record<string, { file_path: string }>
	>()

	for (const entry of entries) {
		const key = `${entry.platform}:${entry.type}` as const

		platformToBuildsMap.set(key, {
			...platformToBuildsMap.get(key),
			[entry.arch]: { file_path: entry.uploadPath },
		})
	}

	return Array.from(platformToBuildsMap.entries()).map(([key, value]) => {
		const [platform, type] = key.split(':', 2)

		if (!(platform && type)) {
			throw new Error('Unable to get platform and type')
		}

		return { platform, type, builds: value }
	})
}
