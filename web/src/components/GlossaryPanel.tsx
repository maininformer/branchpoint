import { useState } from 'react';
import { api } from '../api';
import type { GlossaryEntry } from '../types';

/**
 * Per-branch glossary (§7 nice-to-have).
 *
 * Asks the branch's own session to define its jargon. The question is asked in
 * a throwaway fork so it never becomes part of the branch's history.
 */
export function GlossaryPanel(props: { branchId: string; canRun: boolean; onClose: () => void }) {
  const [entries, setEntries] = useState<GlossaryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.glossary(props.branchId);
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <aside className="glossary">
      <div className="glossary-head">
        <span>Glossary</span>
        <button className="ghost tiny" onClick={props.onClose}>
          close
        </button>
      </div>

      {!entries && !loading && (
        <div className="glossary-empty">
          <p>Ask this branch to define its own technical terms.</p>
          <button className="primary" onClick={run} disabled={!props.canRun}>
            {props.canRun ? 'Build glossary' : 'Say something first'}
          </button>
        </div>
      )}

      {loading && <p className="empty">Reading the branch…</p>}
      {error && <div className="banner banner-error">{error}</div>}

      {entries && entries.length === 0 && <p className="empty">No technical terms found.</p>}
      {entries && entries.length > 0 && (
        <>
          <dl className="glossary-list">
            {entries.map((e) => (
              <div key={e.term}>
                <dt>{e.term}</dt>
                <dd>{e.definition}</dd>
              </div>
            ))}
          </dl>
          <button className="ghost tiny" onClick={run} disabled={loading}>
            refresh
          </button>
        </>
      )}
    </aside>
  );
}
