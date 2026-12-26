import type { Rescue } from './rescue.ts';

type Checkpoint = { read(): number; write(page: number): void };

// One bounded tick makes progress even when the next invocation starts on a new isolate.
export async function automationTick(rescue: Rescue, key: string, checkpoint: Checkpoint, maxPages = 4) {
  const page = checkpoint.read();
  let next = page;
  for (let visited = 0; visited < maxPages; visited++) {
    const result = await rescue.pollPage(key, next);
    if (result.next === null) {
      checkpoint.write(1);
      break;
    }
    next = result.next;
    checkpoint.write(next);
  }
}
