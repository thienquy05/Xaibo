// XAIBO-PROD-658 (V1M-T16c; design §6.14.6, .handoff/v1m-t16c-design.md v2): Settings -> Autonomy. Three one-line preset cards, the token
// and cost thresholds, then a collapsed Advanced holding every policy field as structured inputs (no JSON, no shell text), then Save. Saving
// sends one full policy to the service (parsePolicy decides) and never starts a run; the consequence of lower limits is shown before Save.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { saveClass } from '../model.ts';
import { AGENTS, autonomyDirty, draftOf, MAX_ROWS, NUMBERS, parseAutonomy, pickPreset, PRESET_NAMES, presetLine, problemsToErrors, toPolicy,
  type Draft, type PresetName, type Presets } from './autonomy-view.ts';

type Errors = Record<string, string>;
const fid = (id: string) => `autonomy-${id}`;
const describe = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(' ') || undefined;

function Field(p: { id: string; label: string; hint?: string; value: string; errors: Errors; multiline?: boolean; numeric?: boolean; onChange(v: string): void }) {
  const err = p.errors[p.id], eid = fid(p.id) + '-error', hid = fid(p.id) + '-hint';
  const common = { id: fid(p.id), className: 'x-input', value: p.value, 'aria-invalid': err ? true : undefined, 'aria-describedby': describe(err && eid, p.hint && hid) };
  return (
    <div className="x-afield">
      <label htmlFor={fid(p.id)}>{p.label}</label>
      {p.multiline ? <textarea {...common} rows={3} onChange={(e) => p.onChange(e.target.value)} />
        : <input {...common} inputMode={p.numeric ? 'decimal' : undefined} autoComplete="off" onChange={(e) => p.onChange(e.target.value)} />}
      {p.hint && <span className="x-hint" id={hid}>{p.hint}</span>}
      {err && <span className="x-error" id={eid}>{err}</span>}
    </div>
  );
}

function Group(p: { id: string; legend: string; hint?: string; errors: Errors; children: ReactNode }) {
  const err = p.errors[p.id], eid = fid(p.id) + '-error', hid = fid(p.id) + '-hint';
  return (
    <fieldset className="x-agroup" id={fid(p.id)} aria-describedby={describe(err && eid, p.hint && hid)}>
      <legend>{p.legend}</legend>
      {p.hint && <p className="x-hint" id={hid}>{p.hint}</p>}
      {p.children}
      {err && <p className="x-error" id={eid}>{err}</p>}
    </fieldset>
  );
}

/** The form (server-rendered in tests); AutonomySection owns loading and saving. */
export function AutonomyForm(p: { draft: Draft; presets: Presets; errors: Errors; section: string | null; busy: boolean; note: string; readOnly: boolean; configured?: boolean;
  /** XAIBO-PROD-695 (design §6.6 DD5): Save is filled only while the form differs from what was saved (unknown: filled). */
  dirty?: boolean;
  onChange(d: Draft): void; onPreset(name: PresetName): void; onSave(): void }) {
  const d = p.draft, set = (o: Partial<Draft>) => p.onChange({ ...d, ...o });
  const focusLater = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());
  // design review 10: after Remove, focus goes to the next row's first field, else to Add
  const removeCheck = (i: number) => { set({ checks: d.checks.filter((_, j) => j !== i) }); focusLater(i < d.checks.length - 1 ? fid(`check.${i}.executable`) : 'autonomy-add-check'); };
  const removeRoute = (i: number) => { set({ routing: d.routing.filter((_, j) => j !== i) }); focusLater(i < d.routing.length - 1 ? fid(`route.${i}.tag`) : 'autonomy-add-route'); };
  const allowed = AGENTS.filter((a) => a.reason === null && d.agents.includes(a.id));
  return (
    <section className="x-settings-section" aria-labelledby="autonomy-heading">
      <div>
        <h2 id="autonomy-heading">Autonomy</h2>
        <p className="x-hint">Ceilings for every mission run. Saving never starts a run.</p>
        {p.configured === false && <p className="x-hint">Not saved yet: missions cannot be approved until both thresholds are saved.</p>}
      </div>
      <div className="x-settings-controls x-stack x-autonomy">
        {/* code review 8: nothing is editable while a save is in flight (Save keeps focus; it is guarded, not disabled) */}
        <fieldset className="x-aform" disabled={p.busy} role="none">
        <fieldset className="x-radios x-presets">
          <legend>Preset</legend>
          {PRESET_NAMES.map((n) => (
            <label key={n} className="x-radio x-preset"><input type="radio" name="autonomy-preset" checked={d.preset === n} onChange={() => p.onPreset(n)} /> {presetLine(n, p.presets[n])}</label>))}
          <p className="x-hint">This version prepares local PRs only; nothing merges.</p>
        </fieldset>
        <Field id="tokens" numeric label="Token threshold" hint="Tokens one run may consume; digits only." value={d.tokens} errors={p.errors} onChange={(v) => set({ tokens: v })} />
        <Field id="costUsd" numeric label="Cost threshold (~$)" hint="New work stops near this estimate; it may overshoot." value={d.costUsd} errors={p.errors} onChange={(v) => set({ costUsd: v })} />
        <details className="x-advanced">
          <summary>Advanced</summary>
          <div className="x-advanced-body">
            {NUMBERS.map(([k, id, label]) => <Field key={id} id={id} numeric label={label} value={d[k] as string} errors={p.errors} onChange={(v) => set({ [k]: v } as Partial<Draft>)} />)}
            <div className="x-afield">
              <label htmlFor={fid('merge')}>Merge</label>
              <select id={fid('merge')} value={d.merge} onChange={(e) => set({ merge: e.target.value as Draft['merge'] })}>
                <option value="pr-only">PR only</option><option value="small-auto">Small merges (PR only in this version)</option>
              </select>
            </div>
            <label className="x-radio"><input type="checkbox" checked={d.providerTransport} aria-describedby="autonomy-transport-hint" onChange={(e) => set({ providerTransport: e.target.checked })} /> Send briefs and diffs to the agent provider</label>
            <span className="x-hint" id="autonomy-transport-hint">Off: missions cannot run.</span>
            <Group id="agents" legend="Agents" errors={p.errors}>
              {AGENTS.map((a) => (
                <label key={a.id} className="x-radio"><input type="checkbox" checked={a.reason === null && d.agents.includes(a.id)} disabled={a.reason !== null}
                  onChange={(e) => set({ agents: e.target.checked ? [...d.agents, a.id] : d.agents.filter((x) => x !== a.id) })} /> {a.label}{a.reason && <span className="x-hint"> {a.reason}</span>}</label>))}
            </Group>
            <Field id="sensitivePaths" label="Sensitive paths (one per line)" hint="Changes here always need review as large changes." value={d.sensitivePaths} errors={p.errors} multiline onChange={(v) => set({ sensitivePaths: v })} />
            <Group id="requiredChecks" legend="Required checks" errors={p.errors}
              hint="Each check: a bare command name or a relative path, a working directory of . or a relative folder; nothing may start with / or ~.">
              {d.checks.map((c, i) => { const row = (o: Partial<typeof c>) => set({ checks: d.checks.map((x, j) => (j === i ? { ...x, ...o } : x)) }); return (
                <div key={i} className="x-arow">
                  <Field id={`check.${i}.executable`} label={`Executable, check ${i + 1}`} value={c.executable} errors={p.errors} onChange={(v) => row({ executable: v })} />
                  <Field id={`check.${i}.args`} label={`Arguments, check ${i + 1} (one per line)`} value={c.args} errors={p.errors} multiline onChange={(v) => row({ args: v })} />
                  <Field id={`check.${i}.cwd`} label={`Working directory, check ${i + 1}`} value={c.cwd} errors={p.errors} onChange={(v) => row({ cwd: v })} />
                  <Field id={`check.${i}.timeout`} numeric label={`Timeout seconds, check ${i + 1}`} value={c.timeout} errors={p.errors} onChange={(v) => row({ timeout: v })} />
                  <button type="button" className="x-btn x-btn-quiet" onClick={() => removeCheck(i)}>{`Remove check ${i + 1}`}</button>
                </div>); })}
              <p className="x-row-actions"><button type="button" id="autonomy-add-check" className="x-btn x-btn-secondary" disabled={d.checks.length >= MAX_ROWS}
                onClick={() => { set({ checks: [...d.checks, { executable: '', args: '', cwd: '.', timeout: '600' }] }); focusLater(fid(`check.${d.checks.length}.executable`)); }}>Add check</button>
                {d.checks.length >= MAX_ROWS && <span className="x-hint">Up to {MAX_ROWS} checks.</span>}</p>
            </Group>
            <Group id="routing" legend="Routing" hint="Tasks with this tag use the chosen agent." errors={p.errors}>
              {d.routing.map((r, i) => (
                <div key={i} className="x-arow">
                  <Field id={`route.${i}.tag`} label={`Tag, route ${i + 1}`} value={r.tag} errors={p.errors} onChange={(v) => set({ routing: d.routing.map((x, j) => (j === i ? { ...x, tag: v } : x)) })} />
                  <div className="x-afield"><label htmlFor={fid(`route.${i}.agent`)}>{`Agent, route ${i + 1}`}</label>
                    <select id={fid(`route.${i}.agent`)} value={r.agent} onChange={(e) => set({ routing: d.routing.map((x, j) => (j === i ? { ...x, agent: e.target.value } : x)) })}>
                      {(allowed.length ? allowed : AGENTS.slice(0, 1)).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                    </select></div>
                  <button type="button" className="x-btn x-btn-quiet" onClick={() => removeRoute(i)}>{`Remove route ${i + 1}`}</button>
                </div>))}
              <p className="x-row-actions"><button type="button" id="autonomy-add-route" className="x-btn x-btn-secondary" disabled={d.routing.length >= MAX_ROWS}
                onClick={() => { set({ routing: [...d.routing, { tag: '', agent: 'claude-code' }] }); focusLater(fid(`route.${d.routing.length}.tag`)); }}>Add route</button>
                {d.routing.length >= MAX_ROWS && <span className="x-hint">Up to {MAX_ROWS} routes.</span>}</p>
            </Group>
          </div>
        </details>
        </fieldset>
        <p className="x-hint">Lower limits apply to running missions at once; higher limits apply to future runs only.</p>
        <div className="x-save-row">
          <button type="button" className={saveClass(p.dirty ?? true)} disabled={p.readOnly} aria-disabled={p.busy || undefined} aria-busy={p.busy || undefined} onClick={p.onSave}>Save</button>
          {/* code review 2: a section error is announced in the same polite region */}
          <span aria-live="polite" className={p.section && !p.busy ? 'x-error' : undefined}>{p.busy ? 'Saving…' : p.note || p.section}</span>
        </div>
        {p.readOnly ? <p>Unavailable while the store is read-only.</p> : null}
      </div>
    </section>
  );
}

/** code review 5: the first error on screen (DOM order), whichever field or group it belongs to. */
const focusFirstError = () => requestAnimationFrame(() => {
  const first = document.querySelector<HTMLElement>('section[aria-labelledby="autonomy-heading"] .x-error[id$="-error"]');
  if (first) focusError(first.id.slice('autonomy-'.length, -'-error'.length));
});
/** First focusable control of an error id: the field itself, or a group's first control (design review 3). */
const focusError = (id: string) => requestAnimationFrame(() => {
  const el = document.getElementById(fid(id));
  const target = el?.tagName === 'FIELDSET' ? el.querySelector<HTMLElement>('input:not(:disabled), select, textarea, button') : el;
  target?.closest('details')?.setAttribute('open', '');
  target?.focus();
});

export function AutonomySection({ call, readOnly }: { call: (r: unknown) => Promise<unknown>; readOnly: boolean }) {
  const [loaded, setLoaded] = useState<'loading' | 'failed' | { presets: Presets; configured: boolean }>('loading');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(''); // XAIBO-PROD-695: the draft as last loaded or saved
  const [errors, setErrors] = useState<Errors>({});
  const [section, setSection] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const live = useRef(true);
  // E2E-found: errors are focused from an effect, after the commit that re-enables the form (a frame could run before it)
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => { if (focusTick) focusFirstError(); }, [focusTick]);
  const load = useCallback(() => {
    setLoaded('loading');
    void call({ op: 'autonomy' }).then((r) => {
      if (!live.current) return;
      const a = parseAutonomy(r);
      if (!a) { setLoaded('failed'); return; }
      setLoaded({ presets: a.presets, configured: a.policy !== null });
      const d = draftOf(a.policy, a.presets);
      setDraft(d);
      setSaved(JSON.stringify(d)); // D-A-09: filled only while edited, also before the first save (the Not saved yet line says so)
    }, () => { if (live.current) setLoaded('failed'); });
  }, [call]);
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [load]);
  if (loaded === 'loading' || loaded === 'failed' || !draft) return (
    <section className="x-settings-section" aria-labelledby="autonomy-heading">
      <div><h2 id="autonomy-heading">Autonomy</h2></div>
      <div className="x-settings-controls">{loaded === 'failed' ? <p className="x-row-actions"><span>The current setting is unavailable.</span>
        <button type="button" className="x-btn x-btn-secondary" onClick={load}>Retry</button></p> : <p>Loading the current setting…</p>}</div>
    </section>);
  const save = () => {
    if (busy || readOnly) return;
    setNote(''); setSection(null);
    const r = toPolicy(draft);
    if (!r.ok) { setErrors(r.errors); setFocusTick((t) => t + 1); return; }
    setErrors({}); setBusy(true);
    void call({ op: 'setAutonomy', policy: r.policy }).then((x) => x, () => null).then((x) => {
      if (!live.current) return;
      setBusy(false);
      const o = x as { status?: unknown; problems?: unknown } | null;
      if (o?.status === 'ok') { setNote('Saved.'); setLoaded({ ...loaded, configured: true }); setSaved(JSON.stringify(draft)); return; }
      if (o?.status === 'invalid' && Array.isArray(o.problems)) {
        const m = problemsToErrors((o.problems as { code?: unknown; at?: unknown }[]).filter((q) => typeof q?.code === 'string')
          .map((q) => ({ code: q.code as string, ...(typeof q.at === 'string' ? { at: q.at } : {}) })));
        setErrors(m.fields); setSection(m.section);
        if (Object.keys(m.fields).length) setFocusTick((t) => t + 1);
        return;
      }
      // code review 7: only main's size refusal ('invalid') means too much; anything else is an unknown outcome
      setSection(o?.status === 'refused' && (o as { code?: unknown }).code === 'invalid' ? "Couldn't save; try fewer or shorter entries." : 'Save result unavailable.');
    });
  };
  // code review 6: adding or removing a row re-indexes the rows, so row errors are cleared rather than shown on the wrong row
  return <AutonomyForm draft={draft} dirty={autonomyDirty(draft, saved)} presets={loaded.presets} errors={errors} section={section} busy={busy} note={note} readOnly={readOnly} configured={loaded.configured}
    onChange={(d) => { if (d.checks.length !== draft.checks.length || d.routing.length !== draft.routing.length) setErrors({}); setDraft(d); setNote(''); }}
    onPreset={(n) => { setDraft(pickPreset(draft, n, loaded.presets)); setNote(''); }} onSave={save} />;
}
