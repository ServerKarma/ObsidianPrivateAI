/**
 * The notice above the chat that tells the user the model's context is small or nearly full,
 * so they know answers may start to go off track and can start a new chat.
 */
import type { ContextStatus } from '../agent/pi/PiChatAgent';
import { COMPACT_AT_SHARE } from '../agent/pi/compaction';
import { SMALL_CONTEXT_TOKENS, raiseContextHint, smallContextMessage } from '../services/modelGuidance';
import type { ServerType } from '../services/localServers';

/** How full the conversation's room is when the chat warns: a little before older messages are summarized. */
export const NEAR_LIMIT_FULLNESS = COMPACT_AT_SHARE * 0.75;

export interface ContextWarning {
	/** error: the model no longer sees the whole chat. warning: it soon won't. info: it sees a summary. */
	level: 'error' | 'warning' | 'info';
	text: string;
	/** Offer to start a new chat. */
	offerNewChat: boolean;
}

const tokens = (n: number) => n.toLocaleString('en-US');

/** The notice for the chat's context, or null when there is nothing to say. */
export function contextWarning(status: ContextStatus | null, server?: ServerType, compactionFailed = false): ContextWarning | null {
	if (!status) return null;
	const small = status.contextKnown && status.contextWindow < SMALL_CONTEXT_TOKENS;
	const raise = raiseContextHint(server);
	// A server may say a chat is too long without saying how long it may be.
	const size = status.contextKnown ? `${tokens(status.contextWindow)}-token context` : 'context';
	const hint = small ? ` For more room, ${raise.charAt(0).toLowerCase()}${raise.slice(1)}.` : '';
	if (status.trimmed) {
		return {
			level: 'error',
			text: `This chat no longer fits the model's ${size}, so the oldest messages were left out. ` +
				`Answers may lose track of what was said earlier. A new chat keeps answers on track.${hint}`,
			offerNewChat: true,
		};
	}
	if (status.contextKnown && status.fullness >= NEAR_LIMIT_FULLNESS) {
		const next = compactionFailed
			? 'The model could not summarize older messages, so they will soon be left out.'
			: 'Older messages will be summarized soon, so early details may be missed.';
		return {
			level: 'warning',
			text: `This chat is nearly full: about ${tokens(status.usedTokens)} of the model's ${tokens(status.contextWindow)} tokens. ${next} ` +
				`A new chat keeps answers on track.${hint}`,
			offerNewChat: true,
		};
	}
	if (status.compacted) {
		return {
			level: 'info',
			text: `Older messages were summarized to fit the model's context, so early details may be missed.${hint}`,
			offerNewChat: false,
		};
	}
	if (small) {
		return { level: 'warning', text: smallContextMessage(status.modelId, status.contextWindow, server), offerNewChat: false };
	}
	return null;
}
