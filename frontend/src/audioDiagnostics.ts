type AudioDiagnosticValue = string | number | boolean | null | undefined;

type AudioDiagnosticDetails = Record<string, AudioDiagnosticValue>;

export function reportAudioDiagnostic(
  scope: string,
  event: string,
  details: AudioDiagnosticDetails = {},
): void {
  // Diagnostics run only on state transitions. They never inspect or transmit PCM.
  if (typeof console === "undefined") return;
  console.debug(`[digital-human][audio][${scope}] ${event}`, {
    at: new Date().toISOString(),
    ...details,
  });
}
