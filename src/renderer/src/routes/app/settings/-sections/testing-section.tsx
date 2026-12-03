import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import FormGroup from '@mui/material/FormGroup'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { defineMessages, useIntl } from 'react-intl'

import {
	useTestingSettings,
	useTestingSettingsActions,
} from '../../../../contexts/testing-settings-store-context.ts'

export function TestingSection() {
	const intl = useIntl()

	const enableTestData = useTestingSettings((state) => {
		return state.enableTestData
	})

	const testingSettingsActions = useTestingSettingsActions()

	return (
		<Stack component="section" direction="column" sx={{ gap: 4 }}>
			<Stack direction="column" sx={{ gap: 4 }}>
				<Typography component="h2" variant="sectionLabel">
					{intl.formatMessage(m.testingSectionTitle)}
				</Typography>
			</Stack>

			<FormGroup>
				<FormControlLabel
					control={
						<Checkbox
							checked={enableTestData}
							onChange={(_event, checked) => {
								testingSettingsActions.update({ enableTestData: checked })
							}}
							value="enable-test-data"
						/>
					}
					label={intl.formatMessage(m.testDataOptionLabel)}
					labelPlacement="start"
					sx={{ margin: 0, justifyContent: 'space-between' }}
				/>
			</FormGroup>
		</Stack>
	)
}

const m = defineMessages({
	testingSectionTitle: {
		id: 'routes.app.settings.index.testingSectionTitle',
		defaultMessage: 'Testing',
		description: 'Text for testing section title.',
	},
	testDataOptionLabel: {
		id: 'routes.app.settings.index.testDataOptionLabel',
		defaultMessage: 'Enable test data',
		description: 'Label for option to enable test data.',
	},
})
