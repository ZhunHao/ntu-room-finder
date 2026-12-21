export interface IngestionInput {
  discovered: string;
  firstTeachingDay: string;
  today: string;
  active?: string | null;
  activeLastDay?: string | null;
  staged?: string[];
  forced?: boolean;
  candidateOnly?: boolean;
  weekday?: number;
}

export interface IngestionDecision {
  runFull: boolean;
  activate: boolean;
  reason: string;
  acadsem: string;
}

export const STATE_SQL: string;
export function decideIngestion(input: IngestionInput): IngestionDecision;
export function singaporeToday(now?: Date): { today: string; weekday: number };
export function readState(wranglerJson: unknown): {
  active: string | null;
  activeLastDay: string | null;
  staged: string[];
};
