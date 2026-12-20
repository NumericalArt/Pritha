// Display only known messages. An HTTP error can contain HTML, paths or private task data.
const messages = {
  continuation_choice_required: "No task started. Send again to confirm a new, independent analysis.",
  voice_intake_idempotency_conflict: "The confirmation, files or task settings changed. Check the task cards before sending a new request.",
  voice_intake_recovery_required: "Delivery is unconfirmed. Check the task cards before sending again.",
  voice_operation_recovery_required: "A task may already exist. Check the task cards before sending again.",
  voice_intake_unconfirmed: "The server did not confirm delivery. Retry the same request to check for an existing task.",
  voice_context_unavailable: "The voice session ended. Reconnect and confirm the request again.",
  voice_context_expired: "The voice session expired. Reconnect and confirm the request again.",
  voice_settings_changed: "Voice settings changed. Reconnect and confirm the request again.",
  voice_offline: "Cloud voice is off. Check the voice engine in Settings.",
  voice_confirmation_required: "A spoken instruction is required. Send again and tell Pritha what to do with the files.",
  handoff_confirmation_required: "The task needs a separate confirmation. Confirm the analysis you want before sending again.",
  attachment_integrity_failed: "The file could not be verified. Remove it and attach the original again.",
  attachment_storage_unavailable: "Attachment storage is unavailable. Check storage before sending again.",
  attachment_conflict: "A different file is already registered for this upload. Check your task cards and attach the original again.",
  provider_model_invalid: "The selected model is unavailable. Check the task model in Settings.",
  provider_attachments_unverified: "The selected provider could not verify the attachments. Check the provider in Settings.",
  intake_too_large: "The upload is too large. Keep attachments under 25 MiB in total.",
  file_too_large: "A file exceeds 10 MiB. Choose a smaller file.",
  too_many_files: "Attach up to 8 files at a time.",
  empty_file: "A file is empty. Remove it or attach a non-empty copy.",
  invalid_file: "A file could not be read. Remove it and attach it again.",
  invalid_multipart: "The upload was incomplete. Check your connection and send again.",
  intake_interrupted: "The upload was interrupted. Check your connection and send again.",
  music_import_failed: "Music import failed. Check the audio files and the Local Folder library.",
  voice_intake_failed: "The task could not be confirmed. Check the task cards before sending again.",
};

export function voiceIntakeFailure(error: unknown) {
  const code = typeof error === "string" && Object.hasOwn(messages, error)
    ? error as keyof typeof messages : "voice_intake_failed";
  return { ok: false as const, error: code, operator_note: messages[code] };
}
