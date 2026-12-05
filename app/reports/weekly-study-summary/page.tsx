import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";

import { DateRangeSlider } from "@/components/date-range-slider";
import { TopNavbar } from "@/components/top-navbar";
import { WeeklyStudySummaryCharts } from "@/components/weekly-study-summary-charts";
import type { Database, Tables } from "@/src/types/supabase";
import {
  type StudyCaptionVoteEventRow,
  isPositiveStudyVote,
} from "@/utils/study-vote-events";
import { createClient } from "@/utils/supabase/server";

const DEFAULT_STUDY_COUNT = 8;
const ALL_STUDIES_QUERY_LIMIT = 500;
const QUERY_CHUNK_SIZE = 120;
const QUERY_RETRY_ATTEMPTS = 3;
const QUERY_RETRY_BASE_DELAY_MS = 150;
const QUERY_PAGE_SIZE = 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MS_PER_WEEK = 7 * MS_PER_DAY;

type WeeklyStudySummarySearchParams = Promise<{
  rangeStart?: string;
  rangeEnd?: string;
}>;

type WeeklyStudySummaryPageProps = {
  searchParams: WeeklyStudySummarySearchParams;
};

type StudySummary = Pick<
  Tables<"studies">,
  | "id"
  | "slug"
  | "description"
  | "start_datetime_utc"
  | "end_datetime_utc"
  | "created_datetime_utc"
>;

type StudyCaptionMappingRow = Pick<Tables<"study_caption_mappings">, "id" | "study_id" | "caption_id">;

type StudyVoteRow = Pick<StudyCaptionVoteEventRow, "study_caption_mapping_id" | "vote_value">;

type StudyMetric = {
  study: StudySummary;
  caption_count: number;
  total_votes: number;
  upvotes: number;
  weighted_score: number;
  votes_per_caption: number;
};

const chunkArray = <T,>(items: T[], chunkSize: number): T[][] => {
  if (items.length === 0) {
    return [];
  }

  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += chunkSize) {
    chunks.push(items.slice(index, index + chunkSize));
  }

  return chunks;
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve: () => void) => {
    setTimeout(() => resolve(), ms);
  });

const isLikelyTransientFetchError = (message: string) => {
  const normalized = message.toLowerCase();

  return (
    normalized.includes("fetch failed") ||
    normalized.includes("failed to fetch") ||
    normalized.includes("network") ||
    normalized.includes("timed out") ||
    normalized.includes("econnreset") ||
    normalized.includes("socket hang up")
  );
};

type SupabaseQueryResult<TRow> = {
  data: TRow[] | null;
  error: { message: string } | null;
};

const fetchRowsWithPagination = async <TRow,>({
  contextLabel,
  pageSize = QUERY_PAGE_SIZE,
  runQuery,
}: {
  contextLabel: string;
  pageSize?: number;
  runQuery: (from: number, to: number) => Promise<SupabaseQueryResult<TRow>>;
}): Promise<TRow[]> => {
  for (let attempt = 1; attempt <= QUERY_RETRY_ATTEMPTS; attempt += 1) {
    try {
      const rows: TRow[] = [];
      let from = 0;

      while (true) {
        const to = from + pageSize - 1;
        const { data, error } = await runQuery(from, to);
        if (error) {
          throw new Error(error.message);
        }

        const pageRows = data ?? [];
        rows.push(...pageRows);
        if (pageRows.length < pageSize) {
          return rows;
        }

        from += pageSize;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown query error";
      const transient = isLikelyTransientFetchError(message);
      const hasRemainingRetries = attempt < QUERY_RETRY_ATTEMPTS;
      if (transient && hasRemainingRetries) {
        await wait(QUERY_RETRY_BASE_DELAY_MS * attempt);
        continue;
      }

      throw new Error(`Unable to load ${contextLabel}: ${message}`);
    }
  }

  throw new Error(`Unable to load ${contextLabel}: exhausted retries`);
};

const roundScore = (value: number) => Number(value.toFixed(4));

const getStudyStartMs = (study: StudySummary) => {
  const parsed = Date.parse(study.start_datetime_utc ?? study.created_datetime_utc);
  return Number.isFinite(parsed) ? parsed : null;
};

const getWeekStartMs = (ms: number) => {
  const date = new Date(ms);
  const dayOfWeek = date.getUTCDay();
  const daysSinceMonday = (dayOfWeek + 6) % 7;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - daysSinceMonday);
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const parseOptionalTimestampMs = (rawValue: string | undefined): number | null => {
  if (!rawValue) {
    return null;
  }

  const parsed = Number.parseInt(rawValue, 10);
  return Number.isInteger(parsed) ? parsed : null;
};

const getChartStudyLabel = (study: StudySummary) => {
  if (study.slug) {
    return study.slug.length <= 14 ? study.slug : `${study.slug.slice(0, 14)}…`;
  }

  return `S${study.id}`;
};

const getStudies = async (
  supabase: SupabaseClient<Database>,
  limit: number,
): Promise<StudySummary[]> => {
  const { data, error } = await supabase
    .from("studies")
    .select(
      "id, slug, description, start_datetime_utc, end_datetime_utc, created_datetime_utc",
    )
    .order("id", { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(`Unable to load studies: ${error.message}`);
  }

  return data;
};

const getStudyCaptionMappings = async (
  supabase: SupabaseClient<Database>,
  studyIds: number[],
): Promise<StudyCaptionMappingRow[]> => {
  if (studyIds.length === 0) {
    return [];
  }

  return fetchRowsWithPagination<StudyCaptionMappingRow>({
    contextLabel: "study caption mappings",
    runQuery: async (from, to) =>
      (await supabase
        .from("study_caption_mappings")
        .select("id, study_id, caption_id")
        .in("study_id", studyIds)
        .order("id", { ascending: true })
        .range(from, to)) as SupabaseQueryResult<StudyCaptionMappingRow>,
  });
};

const getVoteSummaryByMappingId = async (
  supabase: SupabaseClient<Database>,
  mappingIds: number[],
): Promise<Map<number, { totalVotes: number; upvotes: number }>> => {
  const voteSummaryByMappingId = new Map<number, { totalVotes: number; upvotes: number }>();
  if (mappingIds.length === 0) {
    return voteSummaryByMappingId;
  }

  await Promise.all(
    chunkArray(mappingIds, QUERY_CHUNK_SIZE).map(async (chunk) => {
      const voteRows = await fetchRowsWithPagination<StudyVoteRow>({
        contextLabel: "study caption vote events",
        runQuery: async (from, to) =>
          (await supabase
            .from("study_caption_vote_events")
            .select("study_caption_mapping_id, vote_value")
            .in("study_caption_mapping_id", chunk)
            .order("id", { ascending: true })
            .range(from, to)) as SupabaseQueryResult<StudyVoteRow>,
      });

      for (const vote of voteRows) {
        if (vote.study_caption_mapping_id === null) {
          continue;
        }

        const current = voteSummaryByMappingId.get(vote.study_caption_mapping_id) ?? {
          totalVotes: 0,
          upvotes: 0,
        };
        current.totalVotes += 1;
        if (isPositiveStudyVote(vote.vote_value)) {
          current.upvotes += 1;
        }

        voteSummaryByMappingId.set(vote.study_caption_mapping_id, current);
      }
    }),
  );

  return voteSummaryByMappingId;
};

const buildStudyMetrics = async ({
  studies,
  mappingsByStudyId,
  voteSummaryByMappingId,
}: {
  studies: StudySummary[];
  mappingsByStudyId: Map<number, StudyCaptionMappingRow[]>;
  voteSummaryByMappingId: Map<number, { totalVotes: number; upvotes: number }>;
}): Promise<StudyMetric[]> =>
  Promise.all(
    studies.map(async (study) => {
      const mappings = mappingsByStudyId.get(study.id) ?? [];
      const captionCount = new Set(mappings.map((mapping) => mapping.caption_id)).size;
      let totalVotes = 0;
      let upvotes = 0;

      for (const mapping of mappings) {
        const voteSummary = voteSummaryByMappingId.get(mapping.id);
        if (!voteSummary) {
          continue;
        }

        totalVotes += voteSummary.totalVotes;
        upvotes += voteSummary.upvotes;
      }

      const weightedScore = totalVotes === 0 ? 0 : upvotes / totalVotes;
      const votesPerCaption = captionCount === 0 ? 0 : totalVotes / captionCount;

      return {
        study,
        caption_count: captionCount,
        total_votes: totalVotes,
        upvotes,
        weighted_score: roundScore(weightedScore),
        votes_per_caption: roundScore(votesPerCaption),
      };
    }),
  );

export const dynamic = "force-dynamic";

export default async function WeeklyStudySummaryPage({
  searchParams,
}: WeeklyStudySummaryPageProps) {
  const params = await searchParams;
  const generatedAtUtc = new Date().toISOString();

  const supabase = await createClient();
  // Loads (effectively) every study, just metadata — no vote joins — so the slider's bounds
  // always span the full history regardless of how narrow a range is currently selected.
  const allStudies = await getStudies(supabase, ALL_STUDIES_QUERY_LIMIT);
  const studiesByWeekStartAsc = [...allStudies]
    .map((study) => {
      const startMs = getStudyStartMs(study);
      return startMs === null ? null : { study, weekStartMs: getWeekStartMs(startMs) };
    })
    .filter((entry): entry is { study: StudySummary; weekStartMs: number } => entry !== null)
    .sort((left, right) => left.weekStartMs - right.weekStartMs);

  const minWeekStartMs = studiesByWeekStartAsc[0]?.weekStartMs ?? null;
  const maxWeekStartMs = studiesByWeekStartAsc[studiesByWeekStartAsc.length - 1]?.weekStartMs ?? null;
  const hasValidBounds = minWeekStartMs !== null && maxWeekStartMs !== null;

  // Default range mirrors the old "8 most recent studies" default, rounded out to whole weeks.
  const defaultRangeStartMs = hasValidBounds
    ? (studiesByWeekStartAsc[Math.max(studiesByWeekStartAsc.length - DEFAULT_STUDY_COUNT, 0)]
        ?.weekStartMs ?? minWeekStartMs)
    : 0;
  const defaultRangeEndMs = hasValidBounds ? maxWeekStartMs : 0;

  const parsedRangeStartMs = parseOptionalTimestampMs(params.rangeStart);
  const parsedRangeEndMs = parseOptionalTimestampMs(params.rangeEnd);
  const hasInvalidRangeParam =
    (params.rangeStart !== undefined && parsedRangeStartMs === null) ||
    (params.rangeEnd !== undefined && parsedRangeEndMs === null);

  const rangeStartMs =
    hasValidBounds && parsedRangeStartMs !== null
      ? clamp(getWeekStartMs(parsedRangeStartMs), minWeekStartMs, maxWeekStartMs)
      : defaultRangeStartMs;
  const rangeEndMsRaw =
    hasValidBounds && parsedRangeEndMs !== null
      ? clamp(getWeekStartMs(parsedRangeEndMs), minWeekStartMs, maxWeekStartMs)
      : defaultRangeEndMs;
  const rangeEndMs = Math.max(rangeEndMsRaw, rangeStartMs);

  const studies = hasValidBounds
    ? allStudies.filter((study) => {
        const startMs = getStudyStartMs(study);
        if (startMs === null) {
          return false;
        }
        const weekStartMs = getWeekStartMs(startMs);
        return weekStartMs >= rangeStartMs && weekStartMs <= rangeEndMs;
      })
    : [];
  const studyIds = studies.map((study) => study.id);

  const mappings = await getStudyCaptionMappings(supabase, studyIds);
  const mappingsByStudyId = new Map<number, StudyCaptionMappingRow[]>();
  for (const studyId of studyIds) {
    mappingsByStudyId.set(studyId, []);
  }

  for (const mapping of mappings) {
    const bucket = mappingsByStudyId.get(mapping.study_id);
    if (!bucket) {
      continue;
    }

    bucket.push(mapping);
  }
  const voteSummaryByMappingId = await getVoteSummaryByMappingId(
    supabase,
    [...new Set(mappings.map((mapping) => mapping.id))],
  );

  const studyMetrics = await buildStudyMetrics({
    studies,
    mappingsByStudyId,
    voteSummaryByMappingId,
  });
  const chartRows = [...studyMetrics].reverse().map((metric) => ({
    study_id: metric.study.id,
    study_label: getChartStudyLabel(metric.study),
    weighted_score_pct: roundScore(metric.weighted_score * 100),
    total_votes: metric.total_votes,
    caption_count: metric.caption_count,
    votes_per_caption: metric.votes_per_caption,
  }));

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <TopNavbar />
      <main className="page-shell flex-1 p-6 text-foreground">
      <section className="app-panel mx-auto w-full max-w-7xl space-y-6 rounded-2xl p-6">
        <header className="space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="app-kicker text-xs font-semibold uppercase tracking-[0.24em]">
                Humor Study Stats
              </p>
              <h1 className="text-2xl font-semibold">Weekly Humor Study Summary</h1>
            </div>
            <Link
              href="/"
              className="app-button inline-flex rounded-lg px-3 py-2 text-sm font-medium transition"
            >
              Home
            </Link>
          </div>
          <div className="space-y-2">
            <p className="app-muted text-sm">
              Studies charted: {chartRows.length} | Generated at: {generatedAtUtc}
            </p>
            <p className="app-muted text-sm">
              This faster view uses study-level aggregates instead of per-caption vote scans.
            </p>
            <p className="app-muted text-sm">
              Weighted score formula: total upvotes / total votes.
            </p>
            <form method="get" className="flex flex-wrap items-end gap-4">
              <label className="app-muted min-w-70 max-w-md flex-1 space-y-1 text-sm">
                <span className="block">Week range</span>
                {hasValidBounds ? (
                  <DateRangeSlider
                    key={`${minWeekStartMs}-${maxWeekStartMs}-${rangeStartMs}-${rangeEndMs}`}
                    startName="rangeStart"
                    endName="rangeEnd"
                    minMs={minWeekStartMs}
                    maxMs={maxWeekStartMs}
                    defaultStartMs={rangeStartMs}
                    defaultEndMs={rangeEndMs}
                    stepMs={MS_PER_WEEK}
                    labelFormat="weekRange"
                    presetWeeks={[4, 8]}
                  />
                ) : null}
              </label>
              <button
                type="submit"
                disabled={!hasValidBounds}
                className="app-button h-9 rounded-md px-3 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60"
              >
                Apply range
              </button>
            </form>
            <p className="app-muted text-xs">
              Drag either end to widen or narrow the range of weeks, then Apply — studies charted
              are every study that started within those weeks.
            </p>
            {hasInvalidRangeParam ? (
              <p className="text-sm text-amber-700 dark:text-amber-300">
                Invalid week range. Using the default range instead.
              </p>
            ) : null}
            {allStudies.length === 0 ? (
              <p className="text-sm text-amber-700 dark:text-amber-300">
                No studies were found in the `studies` table.
              </p>
            ) : studies.length === 0 ? (
              <p className="text-sm text-amber-700 dark:text-amber-300">
                No studies started within the selected week range.
              </p>
            ) : null}
          </div>
        </header>

        <WeeklyStudySummaryCharts data={chartRows} />
      </section>
      </main>
    </div>
  );
}
