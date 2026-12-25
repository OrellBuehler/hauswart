import shared
import SwiftUI

/// The options of a dropdown as the UI kit's `Choice`s.
func taskChoices(_ options: [ChoiceOption]) -> [Choice] {
    options.map { Choice(value: $0.value, label: $0.label) }
}

/// What a quick action or a dialog was asked to do: complete, skip or snooze one task.
struct TaskActionRequest: Identifiable {
    let taskId: String
    let mode: String
    var id: String { taskId + "/" + mode }
}

struct ProgressLine: View {
    let progress: ProgressInfo

    var body: some View {
        HStack(spacing: 8) {
            ProgressView(value: Double(progress.fraction))
                .tint(progress.reached ? Color.orange : Color.green)
            Text(progress.text)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }
}

/// The earliest planned appointment of a task as a small pill; a tap calls `onOpen` with the appointment's id.
struct AppointmentBadgeView: View {
    let chip: AppointmentChip
    let onOpen: (String) -> Void

    var body: some View {
        Button {
            onOpen(chip.id)
        } label: {
            Label(chip.text, systemImage: "calendar.badge.clock")
                .font(.caption2.weight(.semibold))
                .lineLimit(1)
                .foregroundStyle(Color.primary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(Color.secondary.opacity(0.15), in: Capsule())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(chip.label)
    }
}

/// The number of comments of a task; `label` is the spoken form ("3 comments").
struct CommentCountView: View {
    let count: Int32
    let label: String

    var body: some View {
        Label(String(count), systemImage: "bubble.left")
            .font(.caption)
            .foregroundStyle(.secondary)
            .accessibilityLabel(label)
    }
}

/// One task of a list: title, place, status and date, assignee, comments, appointment, progress.
struct TaskRowView: View {
    let row: TaskRow
    let onOpenAppointment: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(row.title)
                .lineLimit(2)
            if !row.place.isEmpty {
                Text(row.place)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            HStack(spacing: 8) {
                Badge(text: row.statusLabel, color: Tone.color(row.tone))
                if !row.dueText.isEmpty {
                    Text(row.dueText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            if row.commentCount > 0 || row.appointment != nil {
                HStack(spacing: 8) {
                    if row.commentCount > 0 {
                        CommentCountView(count: row.commentCount, label: row.commentsLabel)
                    }
                    if let chip = row.appointment {
                        AppointmentBadgeView(chip: chip, onOpen: onOpenAppointment)
                    }
                }
            }
            if let waiting = row.waitingText {
                Label(waiting, systemImage: "icloud.slash")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            if let refused = row.refusedText {
                Label(refused, systemImage: "exclamationmark.triangle")
                    .font(.caption)
                    .foregroundStyle(Tone.red)
                    .lineLimit(1)
            }
            if let assignee = row.assigneeNames {
                Text(assignee)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            if let archived = row.archivedLabel {
                Text(archived)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let progress = row.progress {
                ProgressLine(progress: progress)
            }
        }
    }
}

/// The check at the end of a task's row: completes the task, or opens the dialog of one that asks for a reading.
/// The store runs one action at a time, so the checks of the other rows wait for it.
struct CompleteTaskButton: View {
    let taskId: String
    let title: String
    let busyId: String?
    let onComplete: () -> Void

    var body: some View {
        if busyId == taskId {
            ProgressView()
                .iconButtonTarget()
        } else {
            Button(action: onComplete) {
                Image(systemName: "checkmark.circle")
                    .font(.title2)
                    .iconButtonTarget()
            }
            .buttonStyle(.borderless)
            .disabled(busyId != nil)
            .accessibilityLabel(tr("task_complete_aria", ["title": title]))
        }
    }
}

/// A bar at the bottom that tells what was done and offers "Undo"; it goes away by itself.
struct NoticeBar: View {
    let notice: TaskNotice
    let onUndo: (UndoToken) -> Void
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(notice.message)
                .font(.footnote)
                .foregroundStyle(.white)
                .lineLimit(3)
            Spacer(minLength: 8)
            if let undo = notice.undo {
                Button {
                    onUndo(undo)
                } label: {
                    Text(tr("toast_undo"))
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.yellow)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, notice.undo == nil ? 12 : 4)
        .background(Color.toastBackground, in: RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        // Starts over with another message and ends with the bar, so an older message never cuts a newer one short.
        // `Task` alone is the household task of the shared module.
        .task(id: notice.message) {
            try? await _Concurrency.Task.sleep(for: .seconds(6))
            if !_Concurrency.Task.isCancelled { onDismiss() }
        }
    }
}

/// What the live preview says about the rhythm being edited.
struct PreviewSection: View {
    let preview: PreviewState

    var body: some View {
        Section(tr("preview_title")) {
            if preview.incomplete {
                Text(tr("preview_incomplete"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                Text(preview.summary)
                    .font(.subheadline.weight(.semibold))
                if preview.loading {
                    ProgressView()
                }
                if let error = preview.error {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
                if !preview.statusLabel.isEmpty {
                    HStack(spacing: 8) {
                        Badge(text: preview.statusLabel, color: Tone.color(preview.tone))
                        if !preview.dueText.isEmpty {
                            Text(preview.dueText)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let progress = preview.progress {
                        ProgressLine(progress: progress)
                    }
                    ForEach(preview.reasons, id: \.self) { reason in
                        Text("• " + reason)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Text(tr("preview_note"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}

/// A row of choices that can be switched on and off (weekdays, months).
struct ChipGrid: View {
    let options: [ChoiceOption]
    let chosen: (String) -> Bool
    let onToggle: (String) -> Void

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 48), spacing: 6)], alignment: .leading, spacing: 6) {
            ForEach(options, id: \.value) { option in
                Button {
                    onToggle(option.value)
                } label: {
                    Text(option.label)
                        .font(.footnote)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, minHeight: 32)
                        .background(
                            chosen(option.value) ? Color.accentColor.opacity(0.25) : Color.secondary.opacity(0.12),
                            in: RoundedRectangle(cornerRadius: 8)
                        )
                }
                .buttonStyle(.borderless)
                .selectedTrait(chosen(option.value))
            }
        }
    }
}
