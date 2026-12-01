// What a user is told before Crafthall starts a token-consuming model request (owner decision 2026-11-29).
// One value object for every surface – the web dialog, the CLI prompt and the plugin plan – so the facts and the
// words are the same everywhere. It never carries a prompt, a secret or file contents: only categories of data.

/** Where the model runs, as far as Crafthall can tell. */
export type AiExecution = 'remote' | 'local-inference';

/** Who pays, as far as Crafthall can tell. `unknown`: it depends on how the user's tool is signed in. */
export type AiBilling = 'api-charges' | 'subscription-allowance' | 'local' | 'unknown';

export interface AiDisclosure {
  /** What the AI will do, one sentence in the user's words ("Fix 3 hints from the check in this repository"). */
  readonly action: string;
  /** The provider and the client that sends the request, or null when unknown. */
  readonly provider: string | null;
  /** The model, or null when Crafthall cannot know it (the user's own session picks it). */
  readonly model: string | null;
  readonly execution: AiExecution;
  readonly billing: AiBilling;
  /** Categories of data sent to the model ("the selected hints", "files Claude reads while it works"), never the data. */
  readonly dataCategories: readonly string[];
  /** A token or cost estimate the product can stand behind, or null: the dialog then says consumption is unknown. */
  readonly costEstimate: string | null;
  /** How many requests Crafthall itself starts with this one approval (always the disclosed number, never more). */
  readonly requestCount: number;
  /** True when the request goes to an agent (Claude Code) that makes further model calls on its own (limitation). */
  readonly agentMakesMoreCalls: boolean;
}

export class InvalidDisclosure extends Error {
  constructor(message: string) {
    super(`invalid AI disclosure: ${message}`);
    this.name = 'InvalidDisclosure';
  }
}

const EXECUTIONS: readonly AiExecution[] = ['remote', 'local-inference'];
const BILLINGS: readonly AiBilling[] = ['api-charges', 'subscription-allowance', 'local', 'unknown'];
/** Most requests one approval may cover: Optimize's own run cap (`--max-runs`, at most 10000). */
export const MAX_REQUESTS_PER_APPROVAL = 10_000;

const filled = (text: string | null): string | null => (text && text.trim() ? text.trim() : null);

/** A checked disclosure: an action, at least one data category and a request count from 1 up. */
export function createAiDisclosure(input: AiDisclosure): AiDisclosure {
  const action = filled(input.action);
  if (!action) throw new InvalidDisclosure('the action is empty');
  if (!EXECUTIONS.includes(input.execution)) throw new InvalidDisclosure(`unknown execution "${input.execution}"`);
  if (!BILLINGS.includes(input.billing)) throw new InvalidDisclosure(`unknown billing "${input.billing}"`);
  const dataCategories = input.dataCategories.map((c) => c.trim()).filter(Boolean);
  if (!dataCategories.length) throw new InvalidDisclosure('name at least one category of data that is sent');
  const count = input.requestCount;
  if (!Number.isInteger(count) || count < 1 || count > MAX_REQUESTS_PER_APPROVAL) throw new InvalidDisclosure(`request count ${count} is not a whole number from 1 to ${MAX_REQUESTS_PER_APPROVAL}`);
  return Object.freeze({
    action,
    provider: filled(input.provider),
    model: filled(input.model),
    execution: input.execution,
    billing: input.billing,
    dataCategories: Object.freeze(dataCategories),
    costEstimate: filled(input.costEstimate),
    requestCount: count,
    agentMakesMoreCalls: input.agentMakesMoreCalls,
  });
}
