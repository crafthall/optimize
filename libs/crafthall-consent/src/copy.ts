// The words of the AI confirmation. The question is the owner's suggested copy; the web dialog and the CLI
// prompt both read it from here, so a change lands everywhere at once.
import type { AiBilling, AiDisclosure, AiExecution } from './disclosure.ts';

export const AI_CONSENT_COPY = {
  title: 'Use AI for this action?',
  question: 'This action uses an AI model and will consume tokens. Depending on your provider and plan, it may use your allowance or incur charges. Continue?',
  cancel: 'Cancel',
  confirm: 'Continue with AI',
  /** The fold in the web dialog that holds every fact except the action. */
  details: 'Details',
  detailsMeta: 'Provider, model, data sent, cost and billing',
  costUnknown: 'Unknown before it runs: Crafthall cannot measure it in advance.',
  modelUnknown: 'Chosen by your tool; Crafthall does not know it in advance.',
  providerUnknown: 'Unknown',
  agentMakesMoreCalls:
    'The request goes to an AI agent that decides on its own how many model calls the work needs. Crafthall starts only the request you approve here, but cannot count or stop the agent’s own calls.',
  /** What a CLI prints when it may not ask (no terminal): it never calls a model then. */
  noTerminal: 'refused: this command calls an AI model and needs your confirmation in an interactive terminal; nothing was sent and nothing was spent.',
} as const;

export const EXECUTION_LABEL: Record<AiExecution, string> = {
  remote: 'Remote: the request is sent to the model provider over the internet',
  'local-inference': 'Local: the model runs on this machine',
};

export const BILLING_LABEL: Record<AiBilling, string> = {
  'api-charges': 'Paid API usage, billed to your API key',
  'subscription-allowance': 'Your plan’s usage allowance',
  local: 'No charge: local inference',
  unknown: 'Depends on how your tool is signed in: your plan’s allowance or paid API usage',
};

/** One labelled fact of a disclosure, in the order every surface shows them. */
export interface DisclosureFact {
  readonly label: string;
  readonly value: string;
}

/** The facts of a disclosure as label/value pairs: the dialog's list and the CLI's lines come from this one list. */
export function disclosureFacts(d: AiDisclosure): DisclosureFact[] {
  return [
    { label: 'What the AI will do', value: d.action },
    { label: 'Provider', value: d.provider ?? AI_CONSENT_COPY.providerUnknown },
    { label: 'Model', value: d.model ?? AI_CONSENT_COPY.modelUnknown },
    { label: 'Where it runs', value: EXECUTION_LABEL[d.execution] },
    { label: 'Data sent', value: d.dataCategories.join('; ') },
    { label: 'Requests Crafthall starts', value: String(d.requestCount) },
    { label: 'Tokens and cost', value: d.costEstimate ?? AI_CONSENT_COPY.costUnknown },
    { label: 'Billed as', value: BILLING_LABEL[d.billing] },
  ];
}

/** The disclosure as plain lines for a terminal: question first, then the facts, then the agent limitation. */
export function disclosureLines(d: AiDisclosure): string[] {
  const lines = [AI_CONSENT_COPY.question, ...disclosureFacts(d).map((f) => `  ${f.label}: ${f.value}`)];
  if (d.agentMakesMoreCalls) lines.push(`  Note: ${AI_CONSENT_COPY.agentMakesMoreCalls}`);
  return lines;
}
