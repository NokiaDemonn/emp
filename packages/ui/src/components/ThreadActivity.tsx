import type { Thread } from "@emp/protocol";
import { formatShort } from "../lib/time";
import { useWorkspace } from "../store/context";

/** A draft or live reply is more useful than its age. Give it the whole line on a small tile. */
export function ThreadActivity({ threadId, thread, tile = false }: {
  threadId: string; thread?: Thread | null; tile?: boolean;
}) {
  const draft = useWorkspace((s) => !!s.draftTexts[threadId] || !!s.drafts[threadId]?.length);
  const status = useWorkspace((s) => s.live[threadId]?.status);
  const now = useWorkspace((s) => s.now);
  const activity = draft ? "Draft" : status === "running" ? "Running" : status === "needs-input" ? "Needs input"
    : status === "failed" ? "Failed" : null;
  const detail = activity ?? (thread ? formatShort(thread.updatedAt, now) : "");
  return (
    <span className={tile ? "emp-saved__meta" : "emp-pin__meta"}>
      {tile && activity ? activity : <>
        <span className="emp-truncate">{thread?.harness}</span>
        {detail && <span>· {detail}</span>}
      </>}
    </span>
  );
}
