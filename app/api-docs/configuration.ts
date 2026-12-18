/**
 * Class of the "Open in" menu button Scalar draws on every operation. Scalar
 * has no setting for the menu, so a style rule hides it. The rule is
 * important because Scalar's own layout rule for buttons would otherwise win.
 */
export const OPEN_IN_BUTTON_CLASS = "operation-open-in-button";

export const apiReferenceConfiguration = {
	_integration: "nextjs",
	url: "/openapi.json",
	theme: "purple",
	metaData: {
		title: "TEA Platform API Documentation",
	},
	// No developer toolbar (SDK, hosting and waitlist panels).
	showDeveloperTools: "never",
	// No "Ask AI" chat, which uploads the API description to Scalar's service.
	agent: { disabled: true },
	customCss: `.${OPEN_IN_BUTTON_CLASS} { display: none !important; }`,
} as const;
