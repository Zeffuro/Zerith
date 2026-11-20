import type { AuthoredAddress, BaseCommand, ExecutionContext } from '../types';

export type AuthoredVoiceOwner = Readonly<{ current: () => boolean }>;
const owners = new WeakMap<AuthoredVoiceOwner, { address: AuthoredAddress; command: BaseCommand; context: ExecutionContext }>();

export function authoredVoiceAddress(owner: AuthoredVoiceOwner, context: ExecutionContext | undefined, lineId: string, source: string): AuthoredAddress | undefined {
    const bound = owners.get(owner);
    if (bound && bound.context === context && bound.command.lineId === lineId && bound.command.text === source && owner.current()) return bound.address;
}

export function bindAuthoredVoiceOwner(owner: AuthoredVoiceOwner, context: ExecutionContext, address: AuthoredAddress, command: BaseCommand): void {
    owners.set(owner, { address, command, context });
}
