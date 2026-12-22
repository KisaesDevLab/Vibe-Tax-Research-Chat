// Phase 33 — chip-button row that follows the rendered "Next steps
// (follow-up routing)" markdown block on every assistant answer. A click asks
// for confirmation, since what follows is a new paid turn, and then submits
// the bare verb as a user message; the dispatcher in the
// `cpa-pack-index` skill recognizes the verb and routes the conclusion
// to the destination skill.
import { useState } from 'react';
import { FOLLOW_UP_VERBS, type FollowUpGroup, type FollowUpVerb } from '../../lib/follow-up';

const GROUP_LABEL: Record<FollowUpGroup, string> = {
  package: 'Package',
  carry: 'Carry forward',
  deliver: 'Deliver',
};

const GROUPS: readonly FollowUpGroup[] = ['package', 'carry', 'deliver'];

export function FollowUpActions({
  verbs,
  conclusionEcho,
  disabled,
  onPick,
}: {
  verbs: FollowUpVerb[];
  conclusionEcho?: string;
  disabled?: boolean;
  onPick: (verb: FollowUpVerb) => void;
}) {
  // Chosen but not confirmed. Not kept once sent: a send that fails must leave
  // the buttons usable.
  const [pending, setPending] = useState<FollowUpVerb | null>(null);
  const present = new Set(verbs);
  const pendingVerb = disabled ? undefined : FOLLOW_UP_VERBS.find((v) => v.verb === pending);

  return (
    <div className="border-t border-ink/10 pt-3">
      <div className="text-xs uppercase tracking-wider text-ink/50 mb-2">Follow up</div>
      {conclusionEcho && <div className="text-xs text-ink/60 italic mb-2">{conclusionEcho}</div>}
      <div className="space-y-2">
        {GROUPS.map((g) => {
          const inGroup = FOLLOW_UP_VERBS.filter((v) => v.group === g && present.has(v.verb));
          if (inGroup.length === 0) return null;
          return (
            <div key={g} className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] uppercase tracking-wider text-ink/40 w-28 shrink-0">
                {GROUP_LABEL[g]}
              </span>
              <div className="flex flex-wrap gap-2">
                {inGroup.map((v) => {
                  const isPicked = pendingVerb?.verb === v.verb;
                  return (
                    <button
                      key={v.verb}
                      type="button"
                      onClick={() => setPending(isPicked ? null : v.verb)}
                      disabled={disabled}
                      aria-pressed={isPicked}
                      title={v.hint}
                      aria-label={`${GROUP_LABEL[g]} as ${v.label}`}
                      className={
                        'text-xs px-3 py-1 rounded-full border transition-colors ' +
                        (isPicked
                          ? 'bg-ink text-paper border-ink'
                          : 'border-ink/25 text-ink/70 hover:text-ink hover:border-ink/50 hover:bg-ink/5 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink/70 disabled:hover:border-ink/25')
                      }
                    >
                      {v.label}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {pendingVerb && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <span>Ask for “{pendingVerb.label}”? This starts a new question, with its own cost.</span>
          <button
            type="button"
            onClick={() => {
              setPending(null);
              onPick(pendingVerb.verb);
            }}
            className="text-xs px-3 py-1 bg-ink text-paper rounded"
          >
            Send
          </button>
          <button
            type="button"
            onClick={() => setPending(null)}
            className="text-xs px-3 py-1 border border-ink/20 rounded"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
