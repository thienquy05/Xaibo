// XAIBO-PROD-691 (V1A-T12a; design DD5-02): an icon-only button. Its accessible name is the former action label; a tooltip with the same
// label shows on hover and on keyboard focus, stays while the pointer is over it, is associated by aria-describedby (with any caller's own
// description), and Escape dismisses it (focus or hover alike) until the pointer leaves or focus moves. The icon is aria-hidden.
import { useEffect, useId, useState, type ButtonHTMLAttributes, type Ref } from 'react';
import { Icon } from '../status/StatusBadge.tsx';
import type { IconId } from '../status/icons.ts';

export function IconButton({ icon, label, className = '', wrapClassName = '', onKeyDown, ref, 'aria-describedby': described, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title'>
  & { icon: IconId; label: string; wrapClassName?: string; ref?: Ref<HTMLButtonElement> }) {
  const tip = useId();
  const [dismissed, setDismissed] = useState(false);
  const [hovered, setHovered] = useState(false);
  useEffect(() => { // WCAG 1.4.13: a tooltip opened by hover alone is dismissible with Escape too
    if (!hovered) return undefined;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setDismissed(true); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [hovered]);
  return (
    <span className={`x-tip-wrap${wrapClassName ? ` ${wrapClassName}` : ''}${dismissed ? ' x-tip-dismissed' : ''}`}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => { setHovered(false); setDismissed(false); }} onBlur={() => setDismissed(false)}>
      <button type="button" ref={ref} className={`x-btn x-btn-quiet x-icon-btn${className ? ` ${className}` : ''}`} aria-label={label} aria-describedby={described ? `${tip} ${described}` : tip}
        onKeyDown={(e) => { if (e.key === 'Escape') setDismissed(true); onKeyDown?.(e); }} {...rest}><Icon id={icon} /></button>
      <span role="tooltip" id={tip} className="x-tooltip">{label}</span>
    </span>
  );
}
