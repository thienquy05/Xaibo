// XAIBO-PROD-719 (cleanup B #20): OwnedControls' and AcpControls' shared card timing: first sight, the 300 ms arm, one announcement per new
// request and focus on a response's outcome.
import { useEffect, useRef, useState } from 'react';

const ARM_MS = 300;

/** say: the polite announcement for cards new since the last render (never their content); null says nothing. */
export function useCardTiming<C extends { card: string; outcome: string | null }>(cards: readonly C[], seenAt: Map<string, number>, say: (fresh: C[]) => string | null) {
  const [armed, setArmed] = useState<ReadonlySet<string>>(new Set());
  const [announce, setAnnounce] = useState('');
  const known = useRef<Set<string> | null>(null);
  const focusOutcome = useRef<string | null>(null);
  const outcomes = useRef(new Map<string, HTMLElement>());
  const now = Date.now();
  const armAt = useRef(new Map<string, number>()); // the 300 ms arm counts from this mount's first render of a card
  for (const c of cards) {
    if (!seenAt.has(c.card)) seenAt.set(c.card, now); // first seen by this window
    if (!armAt.current.has(c.card)) armAt.current.set(c.card, now);
  }
  useEffect(() => { // review M3 (L9 mirror): a card's choices arm 300 ms after it first rendered (by card, so a new token never re-arms it)
    const timers = cards.filter((c) => !armed.has(c.card))
      .map((c) => setTimeout(() => setArmed((a) => new Set(a).add(c.card)), Math.max(0, ARM_MS - (Date.now() - (armAt.current.get(c.card) ?? 0)))));
    return () => { for (const t of timers) clearTimeout(t); };
  }, [cards, armed]);
  useEffect(() => { // one polite announcement per new request, never its content; cards present at mount are not new
    if (known.current === null) { known.current = new Set(cards.map((c) => c.card)); return; }
    const fresh = cards.filter((c) => !known.current!.has(c.card));
    for (const c of fresh) known.current.add(c.card);
    const s = say(fresh);
    if (s) setAnnounce(s);
  }, [cards]);
  useEffect(() => { // after a response focus stays on its outcome (only when focus is still in that card)
    const c = focusOutcome.current ? cards.find((x) => x.card === focusOutcome.current && x.outcome) : undefined;
    if (!c) return;
    focusOutcome.current = null;
    const el = outcomes.current.get(c.card);
    if (el?.closest('article')?.contains(document.activeElement)) el.focus();
  }, [cards]);
  return { now, armed, announce, focusOutcome, outcomes };
}
