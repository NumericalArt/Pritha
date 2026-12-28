export function connectionReviewServer(): Promise<{
  base: string; owner: string; provider: string; caller: string; close(): Promise<void>;
}>;
