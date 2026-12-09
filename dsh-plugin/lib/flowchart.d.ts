// Types for flowchart.js (plain JavaScript so DSH can load it without a build).
export declare const NODE_TYPES: readonly string[]
export declare const SYSTEM_PROMPT: string
export declare class ProposalError extends Error {}
export interface FlowchartTurn {
  turn: number
  messages: { role: string; text: string }[]
  tools: { name: string; result: string; isError: boolean }[]
}
export declare function isProtected(element: { origin?: string; locked?: boolean }): boolean
export declare function describeGraph(graph: unknown, maxChars?: number): string
export declare function buildPrompt(turns: FlowchartTurn[], graph: unknown, maxChars?: number, graphChars?: number): string
export declare function retryPrompt(prompt: string, problem: string): string
export declare function parseReply(text: string): Record<string, unknown>
export declare function makeProposal(
  reply: Record<string, unknown>,
  graph: unknown,
  sessionId: string,
  messageIds: string[],
  options?: { sessionTitle?: string },
): { proposal: unknown; graph: unknown; skipped: string[] }
