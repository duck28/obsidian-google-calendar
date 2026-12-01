import { App, Notice, PluginSettingTab, Setting } from "obsidian";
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

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		this.renderConnectionStatus(containerEl);
		this.renderOAuthSection(containerEl);
		this.renderCalendarSelectionSection(containerEl);
		this.renderDisplaySettingsSection(containerEl);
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
				text = "Status: Connected to Google Calendar (read, create & delete events)";
			}
		}

		const banner = containerEl.createDiv({
			cls: `gcal-settings-status ${cls}`,
		});
		banner.createSpan({ text });
	}

	private renderOAuthSection(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName("Google Cloud OAuth 2.0 credentials")
			.setDesc(
				"Create a desktop app OAuth 2.0 client ID in Google Cloud console with the Google Calendar API enabled, then paste your credentials below."
			)
			.setHeading();

		new Setting(containerEl)
			.setName("Client ID")
			.setDesc("Your Google Cloud OAuth 2.0 client ID.")
			.addText((text) =>
				text
					.setPlaceholder("123456789-abc.apps.googleusercontent.com")
					.setValue(this.plugin.settings.clientId)
					.onChange(async (value) => {
						this.plugin.settings.clientId = value.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Client secret")
			.setDesc("Your Google Cloud OAuth 2.0 client secret.")
			.addText((text) => {
				text.inputEl.type = "password";
				text
					.setPlaceholder("GOCSPX-...")
					.setValue(this.plugin.settings.clientSecret)
					.onChange(async (value) => {
						this.plugin.settings.clientSecret = value.trim();
						await this.plugin.saveSettings();
					});
			});

		const authSetting = new Setting(containerEl)
			.setName("Google account")
			.setDesc(
				this.plugin.isConnected()
					? "Your account is connected. You can reconnect (to refresh permissions) or disconnect at any time."
					: "Sign in with Google via your browser to grant calendar view, creation, and deletion access."
			);

		authSetting.addButton((btn) =>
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
				.onClick(async () => {
					this.isAuthenticating = true;
					this.display();
					try {
						const ok = await this.plugin.authenticateInteractive();
						if (ok) {
							await this.loadCalendars();
						}
					} finally {
						this.isAuthenticating = false;
						this.display();
					}
				})
		);

		if (this.plugin.isConnected()) {
			authSetting.addButton((btn) =>
				btn
					.setButtonText("Disconnect")
					.setWarning()
					.onClick(async () => {
						const tokenToRevoke =
							this.plugin.settings.refreshToken ||
							this.plugin.settings.accessToken;
						await revokeToken(tokenToRevoke);
						await this.plugin.clearTokens();
						this.availableCalendars = [];
						new Notice("Disconnected from Google Calendar.");
						await this.plugin.refreshSidebarView();
						this.display();
					})
			);
		}
	}

	private renderCalendarSelectionSection(containerEl: HTMLElement): void {
		if (!this.plugin.isConnected()) {
			return;
		}

		new Setting(containerEl).setName("Calendars").setHeading();

		new Setting(containerEl)
			.setName("Load available calendars")
			.setDesc("Fetch your Google Calendar list to choose which calendars appear in the sidebar.")
			.addButton((btn) =>
				btn.setButtonText("Fetch calendars").onClick(async () => {
					await this.loadCalendars();
					this.display();
				})
			);

		if (this.availableCalendars.length > 0) {
			const selectedSet = new Set(this.plugin.settings.selectedCalendarIds);
			for (const cal of this.availableCalendars) {
				const isChecked =
					selectedSet.has(cal.id) || (cal.primary && selectedSet.has("primary"));
				new Setting(containerEl)
					.setName(cal.summary + (cal.primary ? " (Primary)" : ""))
					.setDesc(cal.id)
					.addToggle((toggle) =>
						toggle.setValue(Boolean(isChecked)).onChange(async (value) => {
							const next = new Set(this.plugin.settings.selectedCalendarIds);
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
						})
					);
			}
		}
	}

	private renderDisplaySettingsSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName("Display and sync").setHeading();

		new Setting(containerEl)
			.setName("Days ahead")
			.setDesc("Number of days of upcoming events to show in the sidebar (1–30).")
			.addSlider((slider) =>
				slider
					.setLimits(1, 30, 1)
					.setValue(this.plugin.settings.daysAhead)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.daysAhead = value;
						await this.plugin.saveSettings();
						await this.plugin.refreshSidebarView();
					})
			);

		new Setting(containerEl)
			.setName("Auto-refresh interval (minutes)")
			.setDesc("How often to refresh events in the background. Set to 0 for manual refresh only.")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("0", "Manual only")
					.addOption("5", "Every 5 minutes")
					.addOption("15", "Every 15 minutes")
					.addOption("30", "Every 30 minutes")
					.addOption("60", "Every 60 minutes")
					.setValue(String(this.plugin.settings.refreshIntervalMinutes))
					.onChange(async (value) => {
						this.plugin.settings.refreshIntervalMinutes = Number(value);
						await this.plugin.saveSettings();
						this.plugin.resetAutoRefreshTimer();
					})
			);

		new Setting(containerEl)
			.setName("Auto-reconnect after sleep")
			.setDesc(
				"Automatically refresh tokens and events when your computer wakes from sleep or regains network connectivity."
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.autoReconnectOnWake)
					.onChange(async (value) => {
						this.plugin.settings.autoReconnectOnWake = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Use 24-hour time format")
			.setDesc("Display event times in 24-hour format instead of AM/PM.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.use24HourFormat)
					.onChange(async (value) => {
						this.plugin.settings.use24HourFormat = value;
						await this.plugin.saveSettings();
						await this.plugin.refreshSidebarView();
					})
			);

		new Setting(containerEl)
			.setName("Show declined events")
			.setDesc("Include events where your RSVP status is declined.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showDeclinedEvents)
					.onChange(async (value) => {
						this.plugin.settings.showDeclinedEvents = value;
						await this.plugin.saveSettings();
						await this.plugin.refreshSidebarView();
					})
			);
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
