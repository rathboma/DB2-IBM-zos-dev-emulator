/** The client sent bytes that break DSS or DDM framing rules. */
export class ProtocolViolation extends Error {
  constructor(
    message: string,
    readonly offset?: number,
  ) {
    super(offset === undefined ? message : `${message} (at byte ${offset})`)
    this.name = 'ProtocolViolation'
  }
}
