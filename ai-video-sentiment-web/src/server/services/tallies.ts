import {
  findSessionsMissingTallies,
  saveSessionTallies,
} from "~/server/repositories/session";
import { computeSessionTallies } from "./summary";

// Runs at startup so nobody has to run the backfill script by hand.
export async function fillMissingSessionTallies(): Promise<number> {
  const stale = await findSessionsMissingTallies();
  await saveSessionTallies(
    stale.map((s) => ({ id: s.id, ...computeSessionTallies(s.utterances) })),
  );
  return stale.length;
}
