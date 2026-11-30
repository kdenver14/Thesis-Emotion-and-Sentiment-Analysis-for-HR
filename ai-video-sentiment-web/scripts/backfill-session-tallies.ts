/** Recomputes every session's stored tallies. Safe to rerun: npx tsx scripts/backfill-session-tallies.ts */
import { PrismaClient } from "@prisma/client";
import { computeSessionTallies } from "../src/server/services/summary";
import type { Score } from "../src/types/analysis";

const db = new PrismaClient();

async function main(): Promise<void> {
  // Completed only, so an in-flight callback isn't overwritten. No orderBy on
  // purpose: fetch order is first-seen order, which breaks ties in the tallies.
  const sessions = await db.analysisSession.findMany({
    where: { status: "COMPLETED" },
    select: {
      id: true,
      utterances: {
        select: { startTime: true, emotions: true, sentiments: true },
      },
    },
  });

  const updates = sessions.map((s) =>
    db.analysisSession.update({
      where: { id: s.id },
      data: computeSessionTallies(
        s.utterances.map((u) => ({
          start_time: u.startTime,
          emotions: JSON.parse(u.emotions) as Score[],
          sentiments: JSON.parse(u.sentiments) as Score[],
        })),
      ),
    }),
  );
  await db.$transaction(updates);
  console.log(`Recomputed ${updates.length} sessions.`);
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => void db.$disconnect());
