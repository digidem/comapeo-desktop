/// <reference types="vite/client" />

declare const __APP_TYPE__:
	'development' | 'internal' | 'release-candidate' | 'production'

interface ImportMetaEnv {
	readonly VITE_FEATURE_TESTING_SETTINGS?: string
}

interface ImportMeta {
	readonly env: ImportMetaEnv
}
