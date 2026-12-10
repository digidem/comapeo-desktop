import { createContext, use } from 'react'
import { createStore, useStore } from 'zustand'

export type TestingSettings = {
	enableTestData: boolean
}

export type TestingSettingsStore = ReturnType<typeof createTestingSettingsStore>

export function createTestingSettingsStore(opts?: {
	initialValue?: TestingSettings
}) {
	const store = createStore(() => {
		return opts?.initialValue || { enableTestData: false }
	})

	const actions = {
		update: (settings: TestingSettings) => {
			store.setState(settings)
		},
	}

	return { instance: store, actions }
}

const TestingSettingsStoreContext = createContext<TestingSettingsStore | null>(
	null,
)
export const TestingSettingsStoreProvider = TestingSettingsStoreContext.Provider

function useTestingSettingsStore() {
	const value = use(TestingSettingsStoreContext)

	if (!value) {
		throw new Error('Must set up TestingSettingsStoreProvider first')
	}

	return value
}

export function useTestingSettings(): TestingSettings
export function useTestingSettings<T>(
	selector: (state: TestingSettings) => T,
): T
export function useTestingSettings<T>(
	selector?: (state: TestingSettings) => T,
) {
	const { instance } = useTestingSettingsStore()
	return useStore(instance, selector!)
}

export function useTestingSettingsActions() {
	const store = useTestingSettingsStore()
	return store.actions
}
