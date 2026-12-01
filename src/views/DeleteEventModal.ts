import { App, Modal, Notice } from "obsidian";
import { isGoogleCalendarError } from "../api/errors";
import { hasWriteCalendarScope } from "../auth/oauth";
import type GoogleCalendarPlugin from "../main";
import { CalendarEvent } from "../types";

function formatEventSchedule(event: CalendarEvent, use24Hour: boolean): string {
	const dateOpts: Intl.DateTimeFormatOptions = {
		weekday: "short",
		month: "short",
		day: "numeric",
		year: "numeric",
	};
	const startDateStr = event.start.toLocaleDateString(undefined, dateOpts);

	if (event.isAllDay) {
		const inclusiveEnd = new Date(event.end);
		inclusiveEnd.setDate(inclusiveEnd.getDate() - 1);
		if (inclusiveEnd.getTime() > event.start.getTime()) {
			const endDateStr = inclusiveEnd.toLocaleDateString(undefined, dateOpts);
			return `${startDateStr} – ${endDateStr} (All day)`;
		}
		return `${startDateStr} (All day)`;
	}

	const timeOpts: Intl.DateTimeFormatOptions = {
		hour: "2-digit",
		minute: "2-digit",
		hour12: !use24Hour,
	};
	const startTime = event.start.toLocaleTimeString(undefined, timeOpts);
	const endTime = event.end.toLocaleTimeString(undefined, timeOpts);
	return `${startDateStr}, ${startTime} – ${endTime}`;
}

export class DeleteEventModal extends Modal {
	private plugin: GoogleCalendarPlugin;
	private event: CalendarEvent;
	private onDeleted?: () => void;
	private isDeleting = false;
	private isClosed = false;

	private scopeBannerEl!: HTMLElement;
	private errorBoxEl!: HTMLElement;
	private deleteBtn!: HTMLButtonElement;

	constructor(
		app: App,
		plugin: GoogleCalendarPlugin,
		event: CalendarEvent,
		onDeleted?: () => void
	) {
		super(app);
		this.plugin = plugin;
		this.event = event;
		this.onDeleted = onDeleted;
	}

	onOpen(): void {
		this.isClosed = false;
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("gcal-delete-modal");

		contentEl.createEl("h2", { text: "Delete Google Calendar event" });

		this.scopeBannerEl = contentEl.createDiv({ cls: "gcal-modal-banner" });
		this.renderScopeBanner();

		this.errorBoxEl = contentEl.createDiv({ cls: "gcal-modal-error gcal-hidden" });

		contentEl.createEl("p", {
			text: "Are you sure you want to delete this event from Google Calendar? This action cannot be undone.",
		});

		const summaryBox = contentEl.createDiv({ cls: "gcal-delete-summary" });
		summaryBox.setCssProps({ "--gcal-calendar-color": this.event.calendarColor });
		summaryBox.createDiv({
			cls: "gcal-delete-summary-title",
			text: this.event.summary,
		});
		summaryBox.createDiv({
			cls: "gcal-delete-summary-meta",
			text: formatEventSchedule(
				this.event,
				this.plugin.settings.use24HourFormat
			),
		});
		summaryBox.createDiv({
			cls: "gcal-delete-summary-meta",
			text: `Calendar: ${this.event.calendarName}`,
		});

		if (this.event.recurringEventId) {
			contentEl.createDiv({
				cls: "gcal-delete-note",
				text: "This is an occurrence of a recurring event. Only this occurrence will be deleted.",
			});
		}

		if (this.event.attendees && this.event.attendees.length > 1) {
			contentEl.createDiv({
				cls: "gcal-delete-note",
				text: "This event has other attendees.",
			});
		}

		const footer = contentEl.createDiv({ cls: "gcal-modal-footer" });
		const cancelBtn = footer.createEl("button", {
			type: "button",
			text: "Cancel",
		});
		cancelBtn.addEventListener("click", () => {
			this.close();
		});

		this.deleteBtn = footer.createEl("button", {
			type: "button",
			text: "Delete event",
			cls: "mod-warning",
		});
		this.deleteBtn.addEventListener("click", () => {
			void this.handleDelete();
		});

		window.setTimeout(() => {
			if (!this.isClosed) {
				cancelBtn.focus();
			}
		}, 10);
	}

	onClose(): void {
		this.isClosed = true;
		this.contentEl.empty();
	}

	private renderScopeBanner(): void {
		this.scopeBannerEl.empty();
		const hasWriteScope = hasWriteCalendarScope(
			this.plugin.settings.grantedScope
		);
		if (hasWriteScope !== false) {
			this.scopeBannerEl.addClass("gcal-hidden");
			return;
		}

		this.scopeBannerEl.removeClass("gcal-hidden");
		this.scopeBannerEl.createSpan({
			text: "Your Google connection currently only has read-only access. Reconnect to grant permission to delete events.",
		});
		const reconnectBtn = this.scopeBannerEl.createEl("button", {
			type: "button",
			text: "Reconnect to enable deleting events",
			cls: "mod-cta",
		});
		reconnectBtn.addEventListener("click", () => {
			void (async () => {
				reconnectBtn.disabled = true;
				const ok = await this.plugin.authenticateInteractive();
				if (!this.isClosed) {
					reconnectBtn.disabled = false;
					if (ok) {
						this.renderScopeBanner();
						this.clearError();
					}
				}
			})();
		});
	}

	private clearError(): void {
		this.errorBoxEl.empty();
		this.errorBoxEl.addClass("gcal-hidden");
	}

	private showError(message: string, showReconnect = false): void {
		this.errorBoxEl.empty();
		this.errorBoxEl.removeClass("gcal-hidden");
		this.errorBoxEl.createDiv({ text: message });

		if (showReconnect) {
			const reconnectBtn = this.errorBoxEl.createEl("button", {
				type: "button",
				text: "Reconnect Google account",
				cls: "mod-cta",
			});
			reconnectBtn.addEventListener("click", () => {
				void (async () => {
					reconnectBtn.disabled = true;
					const ok = await this.plugin.authenticateInteractive();
					if (!this.isClosed) {
						reconnectBtn.disabled = false;
						if (ok) {
							this.renderScopeBanner();
							this.clearError();
						}
					}
				})();
			});
		}
	}

	private async handleDelete(): Promise<void> {
		if (this.isDeleting) {
			return;
		}

		this.clearError();
		this.isDeleting = true;
		this.deleteBtn.disabled = true;
		this.deleteBtn.setText("Deleting...");

		try {
			await this.plugin.client.deleteEvent(
				this.event.calendarId,
				this.event.id
			);
			this.plugin.recordSyncSuccess();
			new Notice(`Deleted event: ${this.event.summary}`);
			this.close();
			this.onDeleted?.();
			void this.plugin.refreshSidebarView(false);
		} catch (err) {
			this.plugin.recordSyncError(err);
			const msg = err instanceof Error ? err.message : String(err);
			const needsReconnect =
				isGoogleCalendarError(err) &&
				(err.kind === "auth_expired" || err.kind === "insufficient_scope");
			this.showError(msg, needsReconnect);
		} finally {
			this.isDeleting = false;
			if (!this.isClosed) {
				this.deleteBtn.disabled = false;
				this.deleteBtn.setText("Delete event");
			}
		}
	}
}
