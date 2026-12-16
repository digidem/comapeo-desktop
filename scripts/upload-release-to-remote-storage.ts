import { globSync, openAsBlob, readFileSync } from 'node:fs'
import { extname, isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { S3mini, type DataInput } from 's3mini'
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
		assetsDir: { type: 'string', default: '.' },
		buildType: { type: 'string' },
		debug: { type: 'boolean' },
		manifestsDir: { type: 'string', default: '.' },
		version: { type: 'string' },
	},
})

v.assert(
	v.object({
		assetsDir: v.string(),
		buildType: v.picklist(['pre', 'rc', 'release']),
		debug: v.optional(v.boolean()),
		manifestsDir: v.string(),
		version: v.string(),
	}),
	values,
)

const MANIFESTS_DIR = isAbsolute(values.manifestsDir)
	? values.manifestsDir
	: join(process.cwd(), values.manifestsDir)

const ASSETS_DIR = isAbsolute(values.assetsDir)
	? values.assetsDir
	: join(process.cwd(), values.assetsDir)

const manifestFiles = globSync('*.manifest.json', { cwd: MANIFESTS_DIR })

if (manifestFiles.length === 0) {
	console.error(`No manifest files found at ${MANIFESTS_DIR}`)
	process.exit(1)
}

const BuildSchema = v.object({
	arch: v.string(),
	assetName: v.string(),
	platform: v.string(),
	type: v.string(),
	uploadPath: v.string(),
})
type Build = v.InferOutput<typeof BuildSchema>

const buildsManifestEntries: Array<Build> = []

for (const filename of manifestFiles) {
	const parsedManifest = JSON.parse(
		readFileSync(join(MANIFESTS_DIR, filename), 'utf-8'),
	)

	v.assert(v.array(BuildSchema), parsedManifest)

	buildsManifestEntries.push(...parsedManifest)
}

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

type UploadInput = {
	contentType: string | undefined
	data: DataInput
	label: string
	uploadPath: string
}

const uploadManifestInput: UploadInput = {
	contentType: 'application/json',
	data: JSON.stringify({
		version: values.version,
		assets: getDownloadsManifestAssets(buildsManifestEntries),
	} satisfies DownloadsManifest),
	label: 'manifest',
	uploadPath: `desktop/${values.buildType}/latest.json`,
}

if (values.debug) {
	console.group(uploadManifestInput.label)
	console.log('Data:', uploadManifestInput.data)
	console.groupEnd()
}

const uploadBuildInputs: Array<UploadInput> = await Promise.all(
	buildsManifestEntries.map(async (entry) => {
		const contentType = EXT_TO_CONTENT_TYPE[extname(entry.assetName)]

		const label = `${entry.type} (${entry.platform}, ${entry.arch})`

		const assetPath = join(ASSETS_DIR, entry.assetName)
		const fileBlob = await openAsBlob(assetPath)

		if (values.debug) {
			console.group(label)
			console.log(`Using artifact at: ${assetPath}`)
			console.log(`Content size: ${fileBlob.size}`)
			console.groupEnd()
		}

		return {
			contentType,
			data: fileBlob,
			label,
			uploadPath: entry.uploadPath,
		}
	}),
)

const uploadResults = await Promise.allSettled(
	[uploadManifestInput, ...uploadBuildInputs].map(
		async ({ contentType, data, label, uploadPath }) => {
			if (values.debug) {
				console.group(label)
				console.log(`Uploading to: ${uploadPath}`)
				console.log(`Content type: ${contentType}`)
				console.groupEnd()
			}

			try {
				await s3.putAnyObject(uploadPath, data, contentType)
				console.log(`✅ Uploaded asset: ${label}`)
			} catch (reason) {
				throw new Error(`Failed to upload asset: ${label}`, {
					cause: reason,
				})
			}
		},
	),
)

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
