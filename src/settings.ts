import {
	App,
	Notice,
	PluginSettingTab,
	SettingDefinitionItem,
	SettingGroupItem,
} from "obsidian";
import { hasWriteCalendarScope, revokeToken } from "./auth/oauth";
import type GoogleCalendarPlugin from "./main";
import { CalendarInfo } from "./types";

export class GoogleCalendarSettingTab extends PluginSettingTab {
	plugin: GoogleCalendarPlugin;
	private availableCalendars: CalendarInfo[] = [];
	private isAuthenticating = false;

	constructor(app: App, plugin: GoogleCalendarPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const calendarItems: SettingGroupItem[] = [
			{
				name: "Load available calendars",
				desc: "Fetch your Google Calendar list to choose which calendars appear in the sidebar.",
				render: (setting) => {
					setting.addButton((btn) =>
						btn.setButtonText("Fetch calendars").onClick(() => {
							void (async () => {
								await this.loadCalendars();
								this.update();
							})();
						})
					);
				},
			},
			...this.availableCalendars.map(
				(cal): SettingGroupItem => ({
					name: cal.summary + (cal.primary ? " (Primary)" : ""),
					desc: cal.id,
					render: (setting) => {
						const selectedSet = new Set(
							this.plugin.settings.selectedCalendarIds
						);
						const isChecked =
							selectedSet.has(cal.id) ||
							(cal.primary && selectedSet.has("primary"));
						setting.addToggle((toggle) =>
							toggle.setValue(Boolean(isChecked)).onChange((value) => {
								void (async () => {
									const next = new Set(
										this.plugin.settings.selectedCalendarIds
									);
									if (cal.primary) {
										next.delete("primary");
									}
									if (value) {
										next.add(cal.id);
									} else {
										next.delete(cal.id);
									}
									this.plugin.settings.selectedCalendarIds = Array.from(next);
									await this.plugin.saveSettings();
									await this.plugin.refreshSidebarView();
								})();
							})
						);
					},
				})
			),
		];

		return [
			{
				name: "Connection status",
				searchable: false,
				render: (setting) => {
					setting.settingEl.empty();
					setting.settingEl.addClass("gcal-status-row");
					this.renderConnectionStatus(setting.settingEl);
				},
			},
			{
				type: "group",
				heading: "Google Cloud OAuth 2.0 credentials",
				items: [
					{
						name: "Setup",
						desc: "Create a desktop app OAuth 2.0 client ID in Google Cloud console with the Google Calendar API enabled, then paste your credentials below.",
						searchable: false,
					},
					{
						name: "Client ID",
						desc: "Your Google Cloud OAuth 2.0 client ID.",
						control: {
							type: "text",
							key: "clientId",
							placeholder: "123456789-abc.apps.googleusercontent.com",
						},
					},
					{
						name: "Client secret",
						desc: "Your Google Cloud OAuth 2.0 client secret.",
						render: (setting) => {
							setting.addText((text) => {
								text.inputEl.type = "password";
								text
									.setPlaceholder("GOCSPX-...")
									.setValue(this.plugin.settings.clientSecret)
									.onChange((value) => {
										this.plugin.settings.clientSecret = value.trim();
										void this.plugin.saveSettings();
									});
							});
						},
					},
					{
						name: "Google account",
						desc: "Connect, reconnect, or disconnect your Google account.",
						render: (setting) => {
							setting.setDesc(
								this.plugin.isConnected()
									? "Your account is connected. You can reconnect (to refresh permissions) or disconnect at any time."
									: "Sign in with Google via your browser to grant calendar view, creation, and deletion access."
							);

							setting.addButton((btn) =>
								btn
									.setButtonText(
										this.isAuthenticating
											? "Waiting for browser..."
											: this.plugin.isConnected()
												? "Reconnect"
												: "Connect to Google Calendar"
									)
									.setCta()
									.setDisabled(this.isAuthenticating)
									.onClick(() => {
										void (async () => {
											this.isAuthenticating = true;
											this.update();
											try {
												const ok = await this.plugin.authenticateInteractive();
												if (ok) {
													await this.loadCalendars();
												}
											} finally {
												this.isAuthenticating = false;
												this.update();
											}
										})();
									})
							);

							if (this.plugin.isConnected()) {
								setting.addButton((btn) =>
									btn
										.setButtonText("Disconnect")
										.setDestructive()
										.onClick(() => {
											void (async () => {
												const tokenToRevoke =
													this.plugin.settings.refreshToken ||
													this.plugin.settings.accessToken;
												await revokeToken(tokenToRevoke);
												await this.plugin.clearTokens();
												this.availableCalendars = [];
												new Notice("Disconnected from Google Calendar.");
												await this.plugin.refreshSidebarView();
												this.update();
											})();
										})
								);
							}
						},
					},
				],
			},
			{
				type: "group",
				heading: "Calendars",
				visible: () => this.plugin.isConnected(),
				items: calendarItems,
			},
			{
				type: "group",
				heading: "Display and sync",
				items: [
					{
						name: "Days ahead",
						desc: "Number of days of upcoming events to show in the sidebar (1–30).",
						control: {
							type: "slider",
							key: "daysAhead",
							min: 1,
							max: 30,
							step: 1,
							defaultValue: 7,
						},
					},
					{
						name: "Auto-refresh interval (minutes)",
						desc: "How often to refresh events in the background. Set to 0 for manual refresh only.",
						control: {
							type: "dropdown",
							key: "refreshIntervalMinutes",
							defaultValue: "15",
							options: {
								"0": "Manual only",
								"5": "Every 5 minutes",
								"15": "Every 15 minutes",
								"30": "Every 30 minutes",
								"60": "Every 60 minutes",
							},
						},
					},
					{
						name: "Auto-reconnect after sleep",
						desc: "Automatically refresh tokens and events when your computer wakes from sleep or regains network connectivity.",
						control: {
							type: "toggle",
							key: "autoReconnectOnWake",
							defaultValue: true,
						},
					},
					{
						name: "Use 24-hour time format",
						desc: "Display event times in 24-hour format instead of AM/PM.",
						control: {
							type: "toggle",
							key: "use24HourFormat",
							defaultValue: true,
						},
					},
					{
						name: "Show declined events",
						desc: "Include events where your RSVP status is declined.",
						control: {
							type: "toggle",
							key: "showDeclinedEvents",
							defaultValue: false,
						},
					},
				],
			},
		];
	}

	getControlValue(key: string): unknown {
		switch (key) {
			case "clientId":
				return this.plugin.settings.clientId;
			case "daysAhead":
				return this.plugin.settings.daysAhead;
			case "refreshIntervalMinutes":
				return String(this.plugin.settings.refreshIntervalMinutes);
			case "autoReconnectOnWake":
				return this.plugin.settings.autoReconnectOnWake;
			case "use24HourFormat":
				return this.plugin.settings.use24HourFormat;
			case "showDeclinedEvents":
				return this.plugin.settings.showDeclinedEvents;
			default:
				return undefined;
		}
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		switch (key) {
			case "clientId":
				this.plugin.settings.clientId =
					typeof value === "string" ? value.trim() : "";
				await this.plugin.saveSettings();
				break;
			case "daysAhead":
				if (typeof value === "number") {
					this.plugin.settings.daysAhead = value;
					await this.plugin.saveSettings();
					await this.plugin.refreshSidebarView();
				}
				break;
			case "refreshIntervalMinutes": {
				const minutes = Number(value);
				if (!Number.isNaN(minutes)) {
					this.plugin.settings.refreshIntervalMinutes = minutes;
					await this.plugin.saveSettings();
					this.plugin.resetAutoRefreshTimer();
				}
				break;
			}
			case "autoReconnectOnWake":
				this.plugin.settings.autoReconnectOnWake = Boolean(value);
				await this.plugin.saveSettings();
				break;
			case "use24HourFormat":
				this.plugin.settings.use24HourFormat = Boolean(value);
				await this.plugin.saveSettings();
				await this.plugin.refreshSidebarView();
				break;
			case "showDeclinedEvents":
				this.plugin.settings.showDeclinedEvents = Boolean(value);
				await this.plugin.saveSettings();
				await this.plugin.refreshSidebarView();
				break;
		}
	}

	private renderConnectionStatus(containerEl: HTMLElement): void {
		const connected = this.plugin.isConnected();
		const status = this.plugin.connectionStatus;
		const writeScope = hasWriteCalendarScope(this.plugin.settings.grantedScope);

		let cls = "is-disconnected";
		let text = "Status: Not connected";

		if (connected) {
			if (status === "auth_required") {
				cls = "is-warning";
				text =
					"Status: Reconnect required — authorization expired or missing permissions";
			} else if (status === "offline") {
				cls = "is-warning";
				text = "Status: Offline — waiting to reconnect";
			} else if (status === "reconnecting") {
				cls = "is-warning";
				text = "Status: Reconnecting to Google Calendar...";
			} else if (writeScope === false) {
				cls = "is-warning";
				text =
					"Status: Connected (read-only) — click Reconnect to enable creating and deleting events";
			} else if (writeScope === null) {
				cls = "is-connected";
				text =
					"Status: Connected to Google Calendar (click Reconnect if you haven't granted event management permissions yet)";
			} else {
				cls = "is-connected";
				text =
					"Status: Connected to Google Calendar (read, create & delete events)";
			}
		}

		const banner = containerEl.createDiv({
			cls: `gcal-settings-status ${cls}`,
		});
		banner.createSpan({ text });
	}

	private async loadCalendars(): Promise<void> {
		try {
			this.availableCalendars = await this.plugin.client.listCalendars();
			new Notice(`Loaded ${this.availableCalendars.length} calendar(s).`);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`Failed to load calendars: ${msg}`);
		}
	}
}
