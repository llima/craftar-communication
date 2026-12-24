// The codes a check in protocol/ can give

export type Reason =
  | 'invalid'
  | 'too_large'
  | 'forbidden'
  | 'log_conflict'
  | 'stale_epoch'
  | 'invite_closed'
  | 'not_a_member'
  | 'unauthenticated'
  | 'code_invalid'
  | 'team_deleted'
  | 'unknown_version'
  | 'unknown_type'
  | 'unknown_field'
  | 'key_not_held'
  | 'head_ahead'
  | 'log_split'

export class Refused extends Error {
  readonly reason: Reason
  readonly where: string
  readonly n: number | undefined

  constructor(reason: Reason, where: string, n?: number) {
    super(`${reason}: ${where}`)
    this.reason = reason
    this.where = where
    this.n = n
  }
}
