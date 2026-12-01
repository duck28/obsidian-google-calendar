import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import { GoogleCalendarErrorKind, isGoogleCalendarError } from "../api/errors";
import type GoogleCalendarPlugin from "../main";
import { CalendarEvent } from "../types";
import { DeleteEventModal } from "./DeleteEventModal";

export const VIEW_TYPE_GOOGLE_CALENDAR = "google-calendar-sidebar-view";

function toDateKey(date: Date): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function formatDayHeading(dateKey: string): string {
	const [year, month, day] = dateKey.split("-").map(Number);
	const date = new Date(year, month - 1, day);

	const today = new Date();
	today.setHours(0, 0, 0, 0);

	const tomorrow = new Date(today);
	tomorrow.setDate(tomorrow.getDate() + 1);

	const diffDays = Math.round((date.getTime() - today.getTime()) / 86_400_000);
	const formatted = date.toLocaleDateString(undefined, {
		weekday: "short",
		month: "short",
		day: "numeric",
	});

	if (diffDays === 0) return `Today — ${formatted}`;
	if (diffDays === 1) return `Tomorrow — ${formatted}`;
	return formatted;
}

function formatEventTime(event: CalendarEvent, use24Hour: boolean): string {
	if (event.isAllDay) {
		return "All day";
	}
	const opts: Intl.DateTimeFormatOptions = {
		hour: "2-digit",
		minute: "2-digit",
		hour12: !use24Hour,
	};
	const startStr = event.start.toLocaleTimeString(undefined, opts);
	const endStr = event.end.toLocaleTimeString(undefined, opts);
	return `${startStr} – ${endStr}`;
}

function formatEventAsMarkdown(event: CalendarEvent, use24Hour: boolean): string {
	const time = formatEventTime(event, use24Hour);
	const parts = [`- **${time}** ${event.summary}`];
	if (event.location) {
		parts.push(`  - Location: ${event.location}`);
	}
	if (event.hangoutLink) {
		parts.push(`  - Meet: ${event.hangoutLink}`);
	}
	if (event.htmlLink) {
		parts.push(`  - [Google Calendar](${event.htmlLink})`);
	}
	return parts.join("\n");
}

export class CalendarSidebarView extends ItemView {
	private plugin: GoogleCalendarPlugin;
	private events: CalendarEvent[] = [];
	private isLoading = false;
	private errorMessage: string | null = null;
	private errorKind: GoogleCalendarErrorKind | null = null;
	private lastUpdated: Date | null = null;
	private expandedEventIds = new Set<string>();

	constructor(leaf: WorkspaceLeaf, plugin: GoogleCalendarPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_GOOGLE_CALENDAR;
	}

	getDisplayText(): string {
		return "Google Calendar";
	}

	getIcon(): string {
		return "calendar";
	}

	async onOpen(): Promise<void> {
		this.render();
		if (this.plugin.isConnected()) {
			await this.refreshEvents();
		}
	}

	async refreshEvents(
		showNotice = false
	): Promise<{ ok: boolean; error?: unknown }> {
		if (!this.plugin.isConnected()) {
			this.events = [];
			this.errorMessage = null;
			this.errorKind = null;
			this.render();
			return { ok: true };
		}

		this.isLoading = true;
		this.errorMessage = null;
		this.errorKind = null;
		this.render();

		try {
			this.events = await this.plugin.client.fetchUpcomingEvents({
				selectedCalendarIds: this.plugin.settings.selectedCalendarIds,
				daysAhead: this.plugin.settings.daysAhead,
				showDeclined: this.plugin.settings.showDeclinedEvents,
			});
			this.lastUpdated = new Date();
			this.plugin.recordSyncSuccess();
			if (showNotice) {
				new Notice("Google Calendar events refreshed.");
			}
			return { ok: true };
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
			this.errorKind = isGoogleCalendarError(err) ? err.kind : "api";
			this.plugin.recordSyncError(err);
			return { ok: false, error: err };
		} finally {
			this.isLoading = false;
			this.render();
		}
	}

	render(): void {
		const container = this.contentEl;
		container.empty();
		container.addClass("gcal-sidebar");

		this.renderHeader(container);

		if (!this.plugin.isConnected()) {
			this.renderDisconnectedState(container);
			return;
		}

		const hasConnectionBanner =
			Boolean(this.errorMessage) ||
			this.plugin.connectionStatus === "offline" ||
			this.plugin.connectionStatus === "auth_required";

		if (hasConnectionBanner) {
			this.renderErrorBanner(container);
			if (this.events.length > 0) {
				this.renderEventGroups(container, true);
			}
			return;
		}

		if (this.isLoading && this.events.length === 0) {
			container.createDiv({
				cls: "gcal-empty-state",
				text: "Loading upcoming events...",
			});
			return;
		}

		if (this.events.length === 0) {
			const emptyEl = container.createDiv({ cls: "gcal-empty-state" });
			emptyEl.createEl("p", {
				text: `No upcoming events in the next ${this.plugin.settings.daysAhead} day(s).`,
			});
			const createBtn = emptyEl.createEl("button", {
				cls: "mod-cta",
				text: "Create event",
			});
			createBtn.addEventListener("click", () => {
				this.plugin.openCreateEventModal();
			});
			return;
		}

		this.renderEventGroups(container, false);
	}

	private renderErrorBanner(container: HTMLElement): void {
		const errorEl = container.createDiv({ cls: "gcal-error-banner" });
		const message =
			this.errorMessage ??
			(this.plugin.connectionStatus === "auth_required"
				? "Google authorization expired or needs updated permissions."
				: "Offline — waiting for connection to reconnect.");
		errorEl.createEl("p", { text: message });

		const actionsEl = errorEl.createDiv({ cls: "gcal-error-actions" });
		const needsInteractiveAuth =
			this.errorKind === "auth_expired" ||
			this.errorKind === "insufficient_scope" ||
			this.plugin.connectionStatus === "auth_required";

		if (needsInteractiveAuth) {
			const reconnectBtn = actionsEl.createEl("button", {
				cls: "mod-cta",
				text: "Reconnect Google account",
			});
			reconnectBtn.addEventListener("click", () => {
				void this.plugin.authenticateInteractive();
			});

			const settingsBtn = actionsEl.createEl("button", {
				text: "Settings",
			});
			settingsBtn.addEventListener("click", () => {
				this.plugin.openSettings();
			});
		} else {
			const reconnectBtn = actionsEl.createEl("button", {
				cls: "mod-cta",
				text: "Reconnect",
			});
			reconnectBtn.addEventListener("click", () => {
				void this.plugin.reconnectSession({
					forceTokenRefresh: true,
					allowInteractiveFallback: true,
					showNotice: true,
				});
			});
		}
	}

	private renderHeader(container: HTMLElement): void {
		const header = container.createDiv({ cls: "gcal-header" });
		const titleWrap = header.createDiv({ cls: "gcal-header-title-wrap" });
		titleWrap.createEl("h4", { text: "Google Calendar", cls: "gcal-title" });

		const status = this.plugin.connectionStatus;
		if (status === "reconnecting") {
			titleWrap.createDiv({
				cls: "gcal-last-updated gcal-status-text is-reconnecting",
				text: "Reconnecting...",
			});
		} else if (status === "offline") {
			titleWrap.createDiv({
				cls: "gcal-last-updated gcal-status-text is-offline",
				text: "Offline — waiting to reconnect",
			});
		} else if (status === "auth_required") {
			titleWrap.createDiv({
				cls: "gcal-last-updated gcal-status-text is-auth-required",
				text: "Reconnect required",
			});
		} else if (this.lastUpdated) {
			const updatedStr = this.lastUpdated.toLocaleTimeString(undefined, {
				hour: "2-digit",
				minute: "2-digit",
				hour12: !this.plugin.settings.use24HourFormat,
			});
			titleWrap.createDiv({
				cls: "gcal-last-updated",
				text: `Updated ${updatedStr}`,
			});
		}

		const actions = header.createDiv({ cls: "gcal-header-actions" });

		if (this.plugin.isConnected()) {
			const createBtn = actions.createEl("button", {
				cls: "clickable-icon",
				attr: { "aria-label": "Create event" },
			});
			setIcon(createBtn, "plus");
			createBtn.addEventListener("click", () => {
				this.plugin.openCreateEventModal();
			});
		}

		const refreshBtn = actions.createEl("button", {
			cls: "clickable-icon",
			attr: { "aria-label": "Refresh events" },
		});
		setIcon(refreshBtn, "refresh-cw");
		if (this.isLoading) {
			refreshBtn.addClass("gcal-spinning");
		}
		refreshBtn.addEventListener("click", () => {
			void this.refreshEvents(true);
		});

		const reconnectBtn = actions.createEl("button", {
			cls: "clickable-icon",
			attr: { "aria-label": "Reconnect to Google Calendar" },
		});
		setIcon(reconnectBtn, "plug");
		if (status === "reconnecting") {
			reconnectBtn.addClass("is-reconnecting");
		} else if (status === "offline" || status === "auth_required") {
			reconnectBtn.addClass("is-attention");
		}
		reconnectBtn.addEventListener("click", () => {
			void this.plugin.reconnectSession({
				forceTokenRefresh: true,
				allowInteractiveFallback: true,
				showNotice: true,
			});
		});

		const settingsBtn = actions.createEl("button", {
			cls: "clickable-icon",
			attr: { "aria-label": "Open plugin settings" },
		});
		setIcon(settingsBtn, "settings");
		settingsBtn.addEventListener("click", () => {
			this.plugin.openSettings();
		});
	}

	private renderDisconnectedState(container: HTMLElement): void {
		const empty = container.createDiv({ cls: "gcal-empty-state" });
		empty.createEl("p", {
			text: "Connect your Google account in settings to view today's and upcoming events.",
		});
		const btn = empty.createEl("button", {
			cls: "mod-cta",
			text: "Open settings",
		});
		btn.addEventListener("click", () => {
			this.plugin.openSettings();
		});
	}

	private renderEventGroups(container: HTMLElement, isStale = false): void {
		const listEl = container.createDiv({
			cls: `gcal-event-list ${isStale ? "is-stale" : ""}`,
		});
		const today = new Date();
		today.setHours(0, 0, 0, 0);
		const todayKey = toDateKey(today);

		const grouped = new Map<string, CalendarEvent[]>();
		for (const event of this.events) {
			const eventDayKey = toDateKey(event.start);
			// Clamp ongoing multi-day events that started before today into Today's group.
			const groupKey = event.start < today ? todayKey : eventDayKey;
			const bucket = grouped.get(groupKey) ?? [];
			bucket.push(event);
			grouped.set(groupKey, bucket);
		}

		const sortedKeys = Array.from(grouped.keys()).sort();
		for (const dayKey of sortedKeys) {
			const dayEvents = grouped.get(dayKey) ?? [];
			const groupEl = listEl.createDiv({ cls: "gcal-day-group" });
			const isToday = dayKey === todayKey;
			const headingEl = groupEl.createDiv({
				cls: `gcal-day-heading ${isToday ? "is-today" : ""}`,
			});
			headingEl.createSpan({
				cls: "gcal-day-heading-label",
				text: formatDayHeading(dayKey),
			});

			const addDayBtn = headingEl.createEl("button", {
				cls: "clickable-icon gcal-day-add-btn",
				attr: { "aria-label": `Add event on ${dayKey}` },
			});
			setIcon(addDayBtn, "plus");
			addDayBtn.addEventListener("click", () => {
				this.plugin.openCreateEventModal(dayKey);
			});

			for (const event of dayEvents) {
				this.renderEventCard(groupEl, event);
			}
		}
	}

	private renderEventCard(parent: HTMLElement, event: CalendarEvent): void {
		const now = new Date();
		const isNow = !event.isAllDay && now >= event.start && now < event.end;
		const isPast = !event.isAllDay && now >= event.end;
		const uniqueKey = `${event.calendarId}:${event.id}:${event.start.toISOString()}`;
		const isExpanded = this.expandedEventIds.has(uniqueKey);

		const card = parent.createDiv({
			cls: `gcal-event-card ${isNow ? "is-now" : ""} ${isPast ? "is-past" : ""}`,
		});
		card.setCssProps({ "--gcal-calendar-color": event.calendarColor });

		const summaryRow = card.createDiv({ cls: "gcal-event-summary-row" });
		summaryRow.addEventListener("click", () => {
			if (this.expandedEventIds.has(uniqueKey)) {
				this.expandedEventIds.delete(uniqueKey);
			} else {
				this.expandedEventIds.add(uniqueKey);
			}
			this.render();
		});

		const metaRow = summaryRow.createDiv({ cls: "gcal-event-meta" });
		metaRow.createSpan({
			cls: "gcal-event-time",
			text: formatEventTime(event, this.plugin.settings.use24HourFormat),
		});

		if (isNow) {
			metaRow.createSpan({ cls: "gcal-now-badge", text: "NOW" });
		}

		summaryRow.createDiv({
			cls: "gcal-event-title",
			text: event.summary,
		});

		if (event.location) {
			summaryRow.createDiv({
				cls: "gcal-event-location",
				text: event.location,
			});
		}

		if (isExpanded) {
			const details = card.createDiv({ cls: "gcal-event-details" });
			details.createDiv({
				cls: "gcal-event-calendar-name",
				text: `Calendar: ${event.calendarName}`,
			});

			if (event.description) {
				details.createDiv({
					cls: "gcal-event-description",
					text: event.description,
				});
			}

			const actionBar = details.createDiv({ cls: "gcal-event-actions" });

			if (event.hangoutLink) {
				actionBar.createEl("a", {
					cls: "gcal-action-link mod-cta",
					text: "Join Google Meet",
					href: event.hangoutLink,
					attr: {
						target: "_blank",
						rel: "noopener noreferrer",
					},
				});
			}

			if (event.htmlLink) {
				actionBar.createEl("a", {
					cls: "gcal-action-link",
					text: "Open in Google Calendar",
					href: event.htmlLink,
					attr: {
						target: "_blank",
						rel: "noopener noreferrer",
					},
				});
			}

			const copyBtn = actionBar.createEl("button", {
				cls: "gcal-action-btn",
				text: "Copy Markdown",
			});
			copyBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				const md = formatEventAsMarkdown(
					event,
					this.plugin.settings.use24HourFormat
				);
				void navigator.clipboard.writeText(md);
				new Notice("Copied event to clipboard.");
			});

			if (event.canWrite !== false) {
				const deleteBtn = actionBar.createEl("button", {
					cls: "gcal-action-btn mod-warning",
					text: "Delete",
				});
				deleteBtn.addEventListener("click", (e) => {
					e.stopPropagation();
					new DeleteEventModal(this.app, this.plugin, event, () => {
						this.expandedEventIds.delete(uniqueKey);
						this.events = this.events.filter(
							(ev) =>
								!(
									ev.calendarId === event.calendarId &&
									ev.id === event.id
								)
						);
						this.render();
					}).open();
				});
			}
		}
	}
}
