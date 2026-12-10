import { Suspense, useMemo } from 'react'
import { useManyDocs, useSingleDocByDocId } from '@comapeo/core-react'
import Box from '@mui/material/Box'
import CircularProgress from '@mui/material/CircularProgress'
import Divider from '@mui/material/Divider'
import IconButton from '@mui/material/IconButton'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import {
	defineMessages,
	useIntl,
	type MessageValue,
	type NoMessageValues,
} from 'react-intl'

import { SyncedIndicatorLine } from '../../../../-shared/synced-indicator-line.tsx'
import { BLACK_00, BLUE_05 } from '../../../../../../../../../shared/colors.ts'
import {
	CategoryIconContainer,
	CategoryIconImage,
} from '../../../../../../../components/category-icon.tsx'
import { GenericRouteNotFoundComponent } from '../../../../../../../components/generic-route-not-found-component.tsx'
import { Icon } from '../../../../../../../components/icon.tsx'
import { useIconSizeBasedOnTypography } from '../../../../../../../hooks/icon.ts'
import {
	COMAPEO_CORE_REACT_ROOT_QUERY_KEY,
	getMatchingCategoryForDocument,
} from '../../../../../../../lib/comapeo.ts'
import { customNotFound } from '../../../../../../../lib/navigation.ts'
import { getLocaleStateQueryOptions } from '../../../../../../../lib/queries/app-settings.ts'

export const Route = createFileRoute(
	'/app/projects/$projectId/_with-map-panel/tracks/$trackDocId/',
)({
	loader: async ({ context, params }) => {
		const {
			projectApi,
			queryClient,
			localeState: { value: lang },
			formatMessage,
		} = context
		const { projectId, trackDocId } = params

		try {
			await queryClient.query({
				staleTime: 'static',
				queryKey: [
					COMAPEO_CORE_REACT_ROOT_QUERY_KEY,
					'projects',
					projectId,
					'track',
					trackDocId,
					{ lang },
				],
				queryFn: async () => {
					return projectApi.track.getByDocId(trackDocId, { lang })
				},
			})
		} catch {
			throw customNotFound({
				data: {
					message: formatMessage(m.trackNotFound, {
						docId: trackDocId.slice(0, 7),
					}),
				},
			})
		}

		await queryClient.query({
			staleTime: 'static',
			queryKey: [
				COMAPEO_CORE_REACT_ROOT_QUERY_KEY,
				'projects',
				projectId,
				'preset',
				{ lang },
			],
			queryFn: async () => {
				return projectApi.preset.getMany({ lang })
			},
		})
	},
	remountDeps: ({ params }) => {
		return params
	},
	notFoundComponent: GenericRouteNotFoundComponent,
	component: RouteComponent,
})

function RouteComponent() {
	const intl = useIntl()

	const router = useRouter()

	const projectId = Route.useParams({
		select: (params) => {
			return params.projectId
		},
	})

	const trackDocId = Route.useParams({
		select: (params) => {
			return params.trackDocId
		},
	})

	const { data: lang } = useSuspenseQuery({
		...getLocaleStateQueryOptions(),
		select: ({ value }) => value,
	})

	const { data: track } = useSingleDocByDocId({
		projectId,
		docType: 'track',
		docId: trackDocId,
		lang,
	})

	const { data: categories } = useManyDocs({
		projectId,
		docType: 'preset',
		lang,
	})

	const backIconSize = useIconSizeBasedOnTypography({
		variant: 'pageTitle',
		multiplier: 1.5,
	})

	const categoryIconSize = useIconSizeBasedOnTypography({
		variant: 'cardHeader',
		multiplier: 2,
	})

	const category = getMatchingCategoryForDocument(track, categories)

	return (
		<Stack direction="column" sx={{ flex: 1, overflow: 'auto' }}>
			<Stack
				component="header"
				direction="row"
				sx={{
					alignItems: 'center',
					borderBottom: `1px solid ${BLUE_05}`,
					gap: 2,
					padding: 4,
				}}
			>
				<IconButton
					onClick={() => {
						if (router.history.canGoBack()) {
							router.history.back()
							return
						}

						router.navigate({
							to: '/app/projects/$projectId',
							params: { projectId },
							replace: true,
						})
					}}
					sx={{ color: (theme) => theme.palette.text.secondary }}
				>
					<Icon name="material-arrow-back" size={backIconSize} />
				</IconButton>

				<Typography variant="pageTitle">
					{intl.formatMessage(m.navTitle)}
				</Typography>
			</Stack>

			<Stack direction="column" sx={{ overflow: 'auto', flex: 1 }}>
				<Stack direction="column" sx={{ paddingBlock: 6, gap: 6 }}>
					<Box sx={{ paddingInline: 6 }}>
						<Typography>
							{intl.formatDate(track.createdAt, {
								year: 'numeric',
								month: 'short',
								day: '2-digit',
								minute: '2-digit',
								hour: '2-digit',
								hourCycle: 'h12',
							})}
						</Typography>
					</Box>

					<Stack direction="column" sx={{ paddingInline: 6 }}>
						<Box sx={{ border: `1px solid ${BLUE_05}`, borderRadius: 2 }}>
							<Stack
								direction="row"
								sx={{
									alignItems: 'center',
									gap: 4,
									padding: 4,
								}}
							>
								{category ? (
									<CategoryIconContainer
										color={category.color || BLACK_00}
										applyBoxShadow
									>
										{category.iconRef?.docId ? (
											<CategoryIconImage
												altText={intl.formatMessage(m.categoryIconAlt, {
													name: category.name || intl.formatMessage(m.tracks),
												})}
												iconDocumentId={category.iconRef.docId}
												projectId={projectId}
												imageStyle={{ aspectRatio: 1, width: categoryIconSize }}
											/>
										) : (
											<Icon name="material-hiking" size={categoryIconSize} />
										)}
									</CategoryIconContainer>
								) : (
									<CategoryIconContainer applyBoxShadow color={BLACK_00}>
										<Icon name="material-hiking" size={categoryIconSize} />
									</CategoryIconContainer>
								)}

								<Typography
									sx={{ overflow: 'auto', overflowWrap: 'break-word' }}
									variant="cardHeader"
								>
									{intl.formatMessage(m.tracks)}
								</Typography>
							</Stack>
						</Box>
					</Stack>

					<Stack direction="column" sx={{ paddingInline: 6, gap: 4 }}>
						<Typography component="h2" variant="sectionLabel">
							{intl.formatMessage(m.descriptionSectionTitle)}
						</Typography>

						<Typography>{track.tags.notes}</Typography>
					</Stack>
				</Stack>

				<Divider />

				<Suspense
					fallback={
						<Box
							sx={{
								display: 'grid',
								flex: 1,
								padding: 10,
								placeItems: 'center',
							}}
						>
							<CircularProgress />
						</Box>
					}
				>
					<TrackObservationsSection
						projectId={projectId}
						trackDocId={trackDocId}
						trackObservationDocIds={track.observationRefs.map(
							({ docId }) => docId,
						)}
						lang={lang}
					/>
				</Suspense>
			</Stack>
		</Stack>
	)
}

const CATEGORY_CONTAINER_SIZE_PX = 64

function TrackObservationsSection({
	projectId,
	trackDocId,
	trackObservationDocIds,
	lang,
}: {
	projectId: string
	trackDocId: string
	trackObservationDocIds: Array<string>
	lang: string
}) {
	const intl = useIntl()

	const router = useRouter()

	const { data: allObservations } = useManyDocs({
		projectId,
		docType: 'observation',
		lang,
	})

	const { data: categories } = useManyDocs({
		projectId,
		docType: 'preset',
		lang,
	})

	const displayedTrackObservations = useMemo(() => {
		return allObservations
			.filter((o) => {
				return !o.deleted && trackObservationDocIds.includes(o.docId)
			})
			.map((o) => {
				return {
					document: o,
					category: getMatchingCategoryForDocument(o, categories),
				}
			})
			.sort((a, b) => {
				return a.document.createdAt < b.document.createdAt ? 1 : -1
			})
	}, [allObservations, categories, trackObservationDocIds])

	return (
		<Stack direction="column" sx={{ flex: 1 }}>
			<Box sx={{ padding: 6 }}>
				<Typography component="h2" variant="sectionLabel">
					{intl.formatMessage(m.observationsSectionTitle, {
						count: displayedTrackObservations.length,
					})}
				</Typography>
			</Box>

			<List component="ul">
				{displayedTrackObservations.map(({ document, category }) => {
					const { createdAt, docId, createdBy } = document

					const title = category
						? category.name
						: intl.formatMessage(m.observationCategoryNameFallback)

					const renderedCategory = category ? (
						<CategoryIconContainer color={category.color || BLACK_00}>
							{category.iconRef?.docId ? (
								<CategoryIconImage
									projectId={projectId}
									iconDocumentId={category.iconRef.docId}
									altText={intl.formatMessage(m.categoryIconAlt, {
										name: category.name,
									})}
									imageStyle={{ width: '100%', aspectRatio: 1 }}
								/>
							) : (
								<Icon
									name="material-symbols-indeterminate-question-box"
									size={40}
								/>
							)}
						</CategoryIconContainer>
					) : (
						<CategoryIconContainer color={BLACK_00}>
							<Icon
								name="material-symbols-indeterminate-question-box"
								size={40}
							/>
						</CategoryIconContainer>
					)
					return (
						<ListItemButton
							key={docId}
							disableTouchRipple
							onClick={() => {
								router.navigate({
									to: '/app/projects/$projectId/observations/$observationDocId',
									params: { projectId, observationDocId: docId },
									search: (prev) => {
										return { ...prev, fromTrackDocId: trackDocId }
									},
									mask: {
										to: '/app/projects/$projectId/observations/$observationDocId',
										params: { projectId, observationDocId: docId },
									},
								})
							}}
							sx={{ paddingInline: 6, paddingBlock: 4 }}
						>
							<Suspense>
								<SyncedIndicatorLine createdByDeviceId={createdBy} />
							</Suspense>

							<Stack direction="row" sx={{ flex: 1, gap: 2, overflow: 'auto' }}>
								<Stack
									direction="column"
									sx={{
										flex: 1,
										gap: 1,
										justifyContent: 'center',
										overflow: 'hidden',
									}}
								>
									<Typography
										variant="cardHeader"
										sx={{
											overflow: 'hidden',
											textOverflow: 'ellipsis',
											whiteSpace: 'nowrap',
										}}
									>
										{title}
									</Typography>

									<Typography
										sx={{
											overflow: 'hidden',
											textOverflow: 'ellipsis',
											whiteSpace: 'nowrap',
										}}
									>
										{intl.formatDate(createdAt, {
											year: 'numeric',
											month: 'short',
											day: '2-digit',
											minute: '2-digit',
											hour: '2-digit',
											hourCycle: 'h12',
										})}
									</Typography>
								</Stack>

								<Box
									sx={{
										aspectRatio: 1,
										display: 'grid',
										placeItems: 'center',
										width: CATEGORY_CONTAINER_SIZE_PX,
									}}
								>
									<Suspense fallback={<CircularProgress />}>
										{renderedCategory}
									</Suspense>
								</Box>
							</Stack>
						</ListItemButton>
					)
				})}
			</List>
		</Stack>
	)
}

const m = defineMessages<{
	readonly navTitle: NoMessageValues
	readonly descriptionSectionTitle: NoMessageValues
	readonly tracks: NoMessageValues
	readonly observationsSectionTitle: { readonly count: number | bigint }
	readonly observationCategoryNameFallback: NoMessageValues
	readonly categoryIconAlt: { readonly name: MessageValue }
	readonly trackNotFound: { readonly docId: MessageValue }
}>({
	navTitle: {
		id: '$1.routes.app.projects.$projectId.tracks.$trackDocId.index.navTitle',
		defaultMessage: 'Track',
		description: 'Displayed title.',
	},
	descriptionSectionTitle: {
		id: '$1.routes.app.projects.$projectId.tracks.$trackDocId.index.descriptionSectionTitle',
		defaultMessage: 'Description',
		description: 'Title for description section.',
	},
	tracks: {
		id: '$1.routes.app.projects.$projectId.tracks.$trackDocId.index.tracks',
		defaultMessage: 'Tracks',
		description: 'Displayed title next to category icon.',
	},
	observationsSectionTitle: {
		id: '$1.routes.app.projects.$projectId.tracks.$trackDocId.index.observationsSectionTitle',
		defaultMessage:
			'{count, plural, one {# Observation} other {# Observations}}',
		description: 'Title for the track observations section.',
	},
	observationCategoryNameFallback: {
		id: '$1.routes.app.projects.$projectId.tracks.$trackDocId.index.observationCategoryNameFallback',
		defaultMessage: 'Not categorized',
		description: 'Fallback name for observation without a matching category.',
	},
	categoryIconAlt: {
		id: 'routes.app.projects.$projectId.tracks.$trackDocId.index.categoryIconAlt',
		defaultMessage: 'Icon for {name} category',
		description:
			'Alt text for icon image displayed for category (used for accessibility tools).',
	},
	trackNotFound: {
		id: '$1.routes.app.projects.$projectId.tracks.$trackDocId.index.trackNotFound',
		defaultMessage: 'Could not find track with ID {docId}',
		description: 'Text displayed when track cannot be found.',
	},
})
