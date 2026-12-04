/** Translate legacy workflow messages at the display boundary, including saved activity details. */
export function activationMessage(message: string) {
  if (/^Admission Fee must be verified paid(?:\s*\(Gate\s*0\))? before any stage unlocks\.$/i.test(message)) {
    return "Admission Fee must be verified paid to activate enrollment before Stage 1 unlocks.";
  }
  if (message === "Admission Fee must be verified paid before scheduling.") {
    return "Verify the Admission Fee to activate enrollment before scheduling.";
  }
  if (message === "Documents stay locked until the Admission Fee is verified paid.") {
    return "Verify the Admission Fee to activate enrollment and unlock documents.";
  }
  return message.replace(/\bGate\s*0\b|\bGate\b/gi, "Activation");
}
