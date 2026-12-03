import type { ComapeoCoreClientApi } from '@comapeo/ipc/client.js'
import type { QueryClient } from '@tanstack/react-query'
import {
	Outlet,
	createRootRouteWithContext,
	type RouterHistory,
} from '@tanstack/react-router'
import type { IntlShape } from 'react-intl'

import type { LocaleState } from '../../../shared/intl.ts'
import type { ActiveProjectIdStore } from '../contexts/active-project-id-store-context.ts'
import type { TestingSettingsStore } from '../contexts/testing-settings-store-context.ts'

export interface RootRouterContext {
	activeProjectIdStore: ActiveProjectIdStore
	clientApi: ComapeoCoreClientApi
	formatMessage: IntlShape['formatMessage']
	history: RouterHistory
	localeState: LocaleState
	queryClient: QueryClient
	testingSettingsStore: TestingSettingsStore
}

export const Route = createRootRouteWithContext<RootRouterContext>()({
	component: RouteComponent,
})

function RouteComponent() {
	return <Outlet />
}
