/** A refusal the caller should see. Anything else is a fault. */
export class Refusal extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}
