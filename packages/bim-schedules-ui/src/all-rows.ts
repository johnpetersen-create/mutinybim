import { MAX_SCHEDULE_WINDOW_ROWS, type RowSet, type ScheduleConnection, type ScheduleEvent, type ScheduleSubscription, type ScheduleTarget } from "./contracts";

/** A new start after a change, before giving up on a schedule that never stays the same for long enough. */
const MAX_RESTARTS = 5;
/** No rows for this long: the connection is down, or the server is. */
const WAIT_MS = 30_000;

/**
 * Every row of a schedule at one revision, in pages, apart from what the grid has loaded. It opens its own subscription,
 * so the grid keeps its page. A change to the rows or the definition while it reads starts it again from the first row:
 * the pages it returns never mix two states. Rejects with a reason to show, and never returns part of a schedule.
 */
export function readAllRows(connection: ScheduleConnection, target: ScheduleTarget, signal?: AbortSignal): Promise<readonly RowSet[]> {
  return new Promise((resolve, reject) => {
    let sub: ScheduleSubscription | null = null;
    // The local connection can reply before open returns, and even before
    // requestWindow returns. Drain replies in order without nesting calls.
    const events: ScheduleEvent[] = [];
    let draining = false;
    let pages: RowSet[] = [];
    let read = 0;
    let total = 0;
    let policyRevision = 0;
    let restarts = 0;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      sub?.close();
      settle();
    };
    const fail = (message: string) => finish(() => reject(new Error(message)));
    const stop = () => fail("The schedule was closed.");
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail("The rows stopped arriving. Check the connection and try again."), WAIT_MS);
    };
    const request = () => {
      wait();
      sub?.requestWindow({ offset: read, limit: MAX_SCHEDULE_WINDOW_ROWS });
    };
    /** False once it has started again too often. */
    const restart = (): boolean => {
      pages = [];
      read = 0;
      restarts += 1;
      if (restarts <= MAX_RESTARTS) return true;
      fail("The schedule kept changing. Try again in a moment.");
      return false;
    };

    const handle = (event: ScheduleEvent) => {
      if (done) return;
      switch (event.type) {
        case "closed":
          return fail(event.message);
        case "patch":
          // A page already read may have changed too.
          if (restart()) request();
          return;
        case "rows": {
          const { rows, window } = event;
          const first = pages[0];
          const changed = first !== undefined && (window.offset === 0 || rows.revision !== first.revision || (event.policyRevision ?? 0) !== policyRevision || event.total !== total || JSON.stringify(rows.columns) !== JSON.stringify(first.columns));
          if (changed) {
            if (!restart()) return;
            if (window.offset !== 0) return request();
          }
          // An answer to a request made before the last restart. The one for `read` is still to come.
          if (window.offset !== read) return;
          policyRevision = event.policyRevision ?? 0;
          pages.push(rows);
          read += rows.rowCount;
          total = event.total;
          if (read >= total) return finish(() => resolve(pages));
          if (rows.rowCount === 0 && !restart()) return;
          return request();
        }
        case "connection":
          // A reopened subscription can have a different policy at the same revision.
          if (event.state === "connected" && pages.length > 0 && restart()) request();
          return;
        case "presence":
          return;
      }
    };

    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop);
    wait();
    const drain = () => {
      if (!sub || draining) return;
      draining = true;
      try {
        for (const event of events) handle(event);
      } catch (error) {
        fail(error instanceof Error ? error.message : "The schedule could not be read.");
      } finally {
        events.length = 0;
        draining = false;
      }
    };
    try {
      sub = connection.open(target, (event) => {
        if (done) return;
        events.push(event);
        drain();
      });
      drain();
    } catch (error) {
      fail(error instanceof Error ? error.message : "The schedule could not be opened.");
    }
  });
}
