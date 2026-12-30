// Export error with a stable code. No Node imports, so the editor bundle can use it.
export class ExportError extends Error {
  code: string
  details?: Record<string, unknown>

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'ExportError'
    this.code = code
    this.details = details
  }

  toPayload(): Record<string, unknown> {
    return {
      error: this.message,
      code: this.code,
      ...(this.details ?? {}),
    }
  }
}
