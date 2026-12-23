/** Why a record that is past its period stays. */
export type RetentionKeepReason = 'open-report' | 'open-work' | 'no-end-date' | 'changed-meanwhile';

export interface RetentionItem {
  type: string;
  id: string;
  /** The day the period is counted from. */
  since: string;
  /** What goes with it, as numbers only. */
  counts?: Record<string, number>;
}

export interface RuleReport {
  rule: string;
  /** null: this rule has no period of its own (posts go as soon as the account is deleted). */
  days: number | null;
  /** Report mode: what would be deleted. Apply mode: what was chosen for this run. */
  due: RetentionItem[];
  deleted: RetentionItem[];
  kept: (RetentionItem & { reason: RetentionKeepReason })[];
  failed: (RetentionItem & { error: string })[];
  /** More records are due than one run may delete; the next run continues. */
  truncated: boolean;
}

export interface RetentionReport {
  mode: 'report' | 'apply';
  startedAt: string;
  finishedAt: string;
  /** Rules without a period. Nothing was looked up for them. */
  off: string[];
  rules: RuleReport[];
}

export interface RetentionOptions {
  /** false (default) = report only, delete nothing. */
  apply?: boolean;
  /** At most this many records per run, over all rules. */
  maxDeletions?: number;
  /** Required to run at all when NODE_ENV=production. */
  allowProduction?: boolean;
  now?: Date;
}

/** One record a rule found. `keep` is set when it must stay although its period has passed. */
export interface Candidate extends Omit<RetentionItem, 'since'> {
  since: Date;
  keep?: RetentionKeepReason;
  /** Deletes it, after checking again that it may go. */
  remove: () => Promise<{ counts?: Record<string, number>; kept?: RetentionKeepReason }>;
}
