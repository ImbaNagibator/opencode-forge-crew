interface TranscriptPart {
  type?: unknown
  text?: unknown
}

interface TranscriptMessage {
  type?: unknown
  content?: unknown
}

/** Extract the last assistant text from a session transcript array (serialized or client shapes). */
export function assistantTextFromMessages(messages: readonly unknown[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as TranscriptMessage | undefined
    if (!message || message.type !== "assistant" || !Array.isArray(message.content)) continue
    const text = message.content
      .filter(
        (part): part is { type: "text"; text: string } =>
          Boolean(part) &&
          typeof part === "object" &&
          (part as TranscriptPart).type === "text" &&
          typeof (part as TranscriptPart).text === "string",
      )
      .map((part) => part.text)
      .join("\n")
      .trim()
    if (text) return text
  }
  return ""
}
