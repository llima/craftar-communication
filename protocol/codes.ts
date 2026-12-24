// Codes for teams, invitations and recovery - STUB

import { type Bytes } from './bytes'

export type Code =
  | { kind: 'team'; secret: Bytes }
  | { kind: 'owner'; secret: Bytes }
  | { kind: 'invite'; team: string; invite: string; secret: Bytes }
  | { kind: 'machine'; team: string; invite: string; secret: Bytes }

export async function writeCode(_c: Code): Promise<string> {
  throw new Error('not implemented')
}

export async function readCode(_s: string): Promise<Code> {
  throw new Error('not implemented')
}

export async function codeHash(_secret: Uint8Array): Promise<string> {
  throw new Error('not implemented')
}

export function writeRecovery(_first20: Uint8Array, _team: string): string {
  throw new Error('not implemented')
}

export function readRecovery(_s: string): { first20: Bytes; teamStart: Bytes } {
  throw new Error('not implemented')
}

export function matchesTeam(_teamStart: Uint8Array, _team: string): boolean {
  throw new Error('not implemented')
}
